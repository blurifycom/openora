export type PathRoute = { test: RegExp; change: string };
export type RoutingRow = { change: string; standard: string };
export type ScopedRule = { rule: string; globs: string[] };

export declare const PATH_ROUTES: PathRoute[];
export declare function routingTable(root: string): RoutingRow[];
export declare function toRepoPath(root: string, path: string): string;
export declare function owningStandards(root: string, path: string): string[];
export declare function scopedRules(root: string, path: string): ScopedRule[];
export declare function moduleDir(root: string, path: string): string | null;
