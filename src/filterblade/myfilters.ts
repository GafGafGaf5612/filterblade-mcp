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

export type MyFiltersDuplicateInput = {
  name: string;
  sourceSaveStateName?: string;
  description?: string;
  isPublic?: boolean;
  tags?: number[];
  expectedRevision: string;
  confirm: string;
};

export type MyFiltersDuplicateResult = {
  saveStateName: string;
  displayName: string;
  iterationCount: number;
  revision: string;
};

export type MyFiltersRenameResult = {
  saveStateName: string;
  displayName: string;
  iterationCount: number;
};

export type MyFiltersSharingResult = {
  saveStateName: string;
  displayName: string;
  isPublic: boolean;
  gameType: string;
  shareLink: string;
  iterationCount: number;
};

export type MyFiltersSetPublicInput = {
  saveStateName: string;
  isPublic: boolean;
  expectedRevision: string;
  expectedIterationCount: number;
  confirm: string;
};

export type MyFiltersSetPublicResult = {
  saveStateName: string;
  displayName: string;
  isPublic: boolean;
  iterationCount: number;
};

export type MyFiltersDeleteResult = {
  deleted: true;
  backupPath: string;
};
