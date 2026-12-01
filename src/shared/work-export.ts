export type WorkFormat = 'directory' | 'zip';
export type WorkIssue = {
  severity: 'warning' | 'error';
  message: string;
  pageId?: string;
  assetId?: string;
};
export type WorkReport = {
  issues: WorkIssue[];
  dirty: boolean;
  target?: string;
  token?: string;
};
export type WorkResult = {
  path: string;
  pages: number;
  assets: number;
  bytes: number;
};
