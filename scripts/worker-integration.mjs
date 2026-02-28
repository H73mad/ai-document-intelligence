const workerBase = process.env.WORKER_BASE_URL ?? "http://localhost:8080";
const mlApiBase = process.env.ML_API_BASE_URL ?? "http://localhost:8000";
const reviewerEmail = process.env.DEMO_REVIEWER_EMAIL ?? "reviewer@demo.local";
const reviewerPassword = process.env.DEMO_REVIEWER_PASSWORD ?? "reviewer123";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;

  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  return { response, body };
}

async function waitForServices() {
  const maxAttempts = 45;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const [{ response: workerResponse, body: workerStatus }, { response: mlResponse, body: mlHealth }] =
        await Promise.all([
          fetchJson(`${workerBase}/status`),
          fetchJson(`${mlApiBase}/health`)
        ]);

      const workerReady =
        workerResponse.ok &&
        workerStatus?.status === "ok" &&
        workerStatus?.dependencies?.postgres === "up" &&
        workerStatus?.dependencies?.mlApi === "up";
      const mlReady = mlResponse.ok && mlHealth?.status === "ok";

      if (workerReady && mlReady) {
        console.log(`Services are ready after ${attempt} checks.`);
        return;
      }

      console.log(
        `Waiting for services (attempt ${attempt}/${maxAttempts}) worker=${workerStatus?.status ?? "n/a"} ml=${mlHealth?.status ?? "n/a"}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`Waiting for services (attempt ${attempt}/${maxAttempts}) error=${message}`);
    }

    await sleep(2000);
  }

  throw new Error("Services did not become healthy in time");
}

async function run() {
  await waitForServices();

  const { response: loginResponse, body: loginBody } = await fetchJson(`${workerBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: reviewerEmail, password: reviewerPassword })
  });

  if (!loginResponse.ok || !loginBody?.accessToken) {
    throw new Error(`Login failed: ${JSON.stringify(loginBody)}`);
  }

  const accessToken = loginBody.accessToken;
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json"
  };

  const { response: meResponse, body: meBody } = await fetchJson(`${workerBase}/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!meResponse.ok || meBody?.user?.role !== "reviewer") {
    throw new Error(`Auth identity check failed: ${JSON.stringify(meBody)}`);
  }

  const { response: createResponse, body: createBody } = await fetchJson(`${workerBase}/jobs/process`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      content: "Invoice from Orion Supplies. Total Amount: 4200. Due Date: 2025-09-11"
    })
  });

  if (createResponse.status !== 202 || !createBody?.jobId) {
    throw new Error(`Job creation failed: ${JSON.stringify(createBody)}`);
  }

  const jobId = createBody.jobId;
  console.log(`Created job ${jobId}`);

  let lastJobStatus = null;
  for (let attempt = 1; attempt <= 40; attempt += 1) {
    await sleep(1000);
    const { response: jobResponse, body: jobBody } = await fetchJson(`${workerBase}/jobs/${jobId}`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!jobResponse.ok) {
      throw new Error(`Job polling failed: ${JSON.stringify(jobBody)}`);
    }

    lastJobStatus = jobBody;
    if (jobBody.status === "completed") {
      break;
    }

    if (jobBody.status === "failed") {
      throw new Error(`Job failed: ${JSON.stringify(jobBody)}`);
    }
  }

  if (!lastJobStatus || lastJobStatus.status !== "completed" || !lastJobStatus.result?.documentType) {
    throw new Error(`Job did not complete successfully: ${JSON.stringify(lastJobStatus)}`);
  }

  const { response: analyticsResponse, body: analyticsBody } = await fetchJson(`${workerBase}/analytics`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!analyticsResponse.ok || Number(analyticsBody?.totalJobs ?? 0) < 1) {
    throw new Error(`Analytics verification failed: ${JSON.stringify(analyticsBody)}`);
  }

  console.log("Worker integration smoke test passed.");
}

run().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Worker integration smoke test failed: ${message}`);
  process.exit(1);
});
