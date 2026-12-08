export interface DynamicQuestion {
  id: number | string;
  text: string;
}

export type QuestionChecks = Record<string, boolean | undefined>;

export function assignUniqueItemIds<T extends object>(
  items: Array<T & { id?: unknown }>
): Array<Omit<T, "id"> & { id: number }>;
export function getSelectedQuestions<T extends DynamicQuestion>(
  questions: T[],
  questionChecks: QuestionChecks
): T[];
export function buildQuestionMessage(
  questions: DynamicQuestion[],
  questionChecks: QuestionChecks,
  tone: "Email" | "WhatsApp"
): string;
