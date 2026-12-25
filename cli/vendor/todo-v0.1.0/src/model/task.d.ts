// What task.js makes of a parser's output, for a Tasklines file (other formats have more).
export type TaskStatus = "open" | "active" | "done" | "cancelled";

/** Raw parser output, which only finishModel reads. */
export interface RawModel {
  tasks: readonly { after: readonly { key: string; lag: number }[] }[];
}

/** A stretch of the text, by its offsets. */
export interface Span {
  from: number;
  to: number;
}

export interface ModelTask {
  /** t and its place in the file, from 0. */
  id: string;
  /** Its ^id. */
  key: string | null;
  /** The id of the task it is part of. */
  parent: string | null;
  title: string;
  /** Its heading's place in the model's sections. */
  section: number | null;
  /** The text under it, a line each. */
  notes: string;
  status: TaskStatus;
  created: string | null;
  start: string | null;
  due: string | null;
  done: string | null;
  priority: "high" | "low" | null;
  /** Hours of work. */
  estimate: number | null;
  /** An interval such as 2w. */
  recurrence: string | null;
  /** What after: names, by id. Names of no task are left out, with a warning. */
  dependsOn: { id: string; type: "FS"; /** Days to wait after it is finished. */ lag: number }[];
  needs: string[];
  gives: string[];
  assignees: string[];
  tags: string[];
  images: { url: string; alt: string }[];
  source: {
    /** From 1. */
    line: number;
    endLine: number;
    /** Where its [ ] begins, what is in that, where its title ends, and its last field. */
    from: number;
    box: number;
    titleEnd: number;
    end: number;
    /** Its fields by name (a tag by itself, with its #); the first, of one written twice. */
    fields: Partial<Record<string, Span>>;
  };
}

export interface ModelPerson {
  /** The name after @. */
  key: string;
  /** The text after the name. */
  title: string;
  can: string[];
}

export interface Diagnostic {
  severity: "error" | "warning" | "info";
  line: number | null;
  message: string;
}

export interface Model<T extends ModelTask = ModelTask> {
  title: string | null;
  sections: { title: string; level: number; line: number }[];
  tasks: T[];
  people: ModelPerson[];
  diagnostics: Diagnostic[];
}

export function finishModel(raw: RawModel): Model;
