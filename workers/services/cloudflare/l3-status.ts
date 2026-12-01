// Status/result shapes for the Layer 3 (IP Lists) deployment mode.

export interface IpListInfo {
  id: string;
  name: string;
  numItems: number;
}

export interface L3AccountStatus {
  accountId: string;
  accountName: string;
  workerDeployed: boolean;
  kvNamespaceId: string | null;
  lapiUrl: string | null;
  ipListName: string;
  ipListMaxItemsPerList: number;
  /** The single managed list (matched by exact name), or null if it doesn't exist yet. */
  managedList: IpListInfo | null;
  /** Every IP-kind list on the account, regardless of name — lets the UI show what exists and help pick a free name. */
  allLists: IpListInfo[];
}

export interface ConsistencyCheckResult {
  ok: boolean;
  checks: Array<{ name: string; pass: boolean; detail?: string }>;
}
