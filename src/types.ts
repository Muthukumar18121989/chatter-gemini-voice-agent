export type Warehouse = 'Chennai' | 'Delhi' | 'Pune';

export type AgentVoice = 'Zephyr' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir';

export interface ForecastRecord {
  sku: string;
  name: string;
  category: string;
  warehouse: Warehouse;
  stockOnHand: number;
  unit: string;
  reorderPoint: number;
  forecastNext7Days: number[];
  total7DayDemand: number;
  daysOfCover: number;
  updatedAt: string;
}

export interface SopRecord {
  id: string;
  title: string;
  category: string;
  summary: string;
  steps: string[];
  sla: string;
  owner: string;
}

export type TicketStatus = 'Open' | 'In Progress' | 'Escalated' | 'Resolved';
export type TicketPriority = 'P1 - Critical' | 'P2 - High' | 'P3 - Medium';

export interface TicketRecord {
  id: string;
  warehouse: Warehouse;
  summary: string;
  category: string;
  priority: TicketPriority;
  status: TicketStatus;
  assignee: string;
  createdAt: string;
  notes: string;
}

export interface SourceReference {
  id: string;
  label: string;
  type: 'forecast' | 'sop' | 'ticket';
  data: unknown;
}

export type ActionType =
  | 'create_stock_transfer'
  | 'raise_purchase_order'
  | 'create_ticket'
  | 'update_ticket';

export interface PendingAction {
  id: string;
  action: ActionType;
  params: Record<string, unknown>;
  readback: string;
  userUtterance: string;
  sourcesUsed: SourceReference[];
  createdAt: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'failed';
  resultId?: string;
  endpointUsed?: string;
  error?: string;
}

export interface AuditLogEntry {
  id: string;
  actionId?: string;
  time: string;
  userUtterance: string;
  action: ActionType;
  hub: string;
  sku: string;
  parameters: Record<string, unknown>;
  sourcesUsed: SourceReference[];
  resultId: string;
  status: 'Executed' | 'Cancelled' | 'Failed';
  endpointMode: string;
}

export interface TranscriptTurn {
  id: string;
  role: 'user' | 'chatter';
  text: string;
  normalizedLabel?: string;
  timestamp: string;
  latencyMs?: number;
  hubUsed?: Warehouse;
  sources?: SourceReference[];
  hubChoices?: Warehouse[];
  hubPromptSku?: string;
  hubPromptQuery?: string;
  hubChoiceResolved?: boolean;
  isStreaming?: boolean;
}

export type SpeechLanguageCode = 'en-IN' | 'ta-IN' | 'hi-IN';

export type ReplyLanguage = 'Auto' | 'Tanglish' | 'Hinglish' | 'Tamil' | 'Hindi' | 'English';

export interface AppSettings {
  erpBaseUrl: string;
  itsmBaseUrl: string;
  voiceName: AgentVoice;
  speechLanguageCode: SpeechLanguageCode;
  replyLanguage: ReplyLanguage;
  defaultWarehouse: Warehouse | 'All';
}

export type BenchmarkLanguage = 'English' | 'Tamil' | 'Hindi' | 'Tanglish' | 'Hinglish';

export interface BenchmarkQuestion {
  id: string;
  language: BenchmarkLanguage;
  category: 'Forecast' | 'SOP' | 'Ticket' | 'Multi-Source' | 'Out-of-Scope';
  question: string;
  expectedFacts: string[];
  expectedAnswer: string;
  expectedTools: string[];
}

export interface BenchmarkResult {
  id: string;
  language: BenchmarkLanguage;
  category: string;
  question: string;
  expectedAnswer: string;
  actualAnswer: string;
  toolsCalled: string[];
  sources: SourceReference[];
  passed: boolean;
  reason: string;
  latencyMs: number;
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}
