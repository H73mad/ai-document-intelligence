export type AnalysisResult = {
  documentType: string;
  confidence: number;
  extractedFields: Record<string, string>;
  riskFlags: string[];
};

export type CreateJobRequest = {
  content?: string;
};

export type JobRecord = {
  id: string;
  user_id: string | null;
  status: "queued" | "processing" | "completed" | "failed";
  input_content: string;
  input_type: "text" | "file";
  file_name: string | null;
  result: AnalysisResult | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};
