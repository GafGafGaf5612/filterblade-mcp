export type MyFilterSummary = {
  saveStateName: string;
  displayName: string;
  iterationCount: number;
  dateModified: number;
  isPublic: boolean;
  gameType: string;
  baseFilter: string;
  tags: number[];
};

export type MyFiltersSaveInput = {
  mode: "create" | "update";
  name: string;
  saveStateName?: string;
  description?: string;
  isPublic?: boolean;
  tags?: number[];
  expectedRevision: string;
  expectedIterationCount?: number;
};

export type MyFiltersLoadResult = {
  revision: string;
  changeCount: number;
  iterationCount: number;
  warnings: string[];
};

export type MyFiltersSaveResult = {
  saveStateName: string;
  iterationCount: number;
  revision: string;
  warnings?: string[];
};

export type MyFiltersDeleteResult = {
  deleted: true;
  backupPath: string;
};
