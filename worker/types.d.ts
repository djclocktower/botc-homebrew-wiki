// The shapes the Worker's rules are written against. Types only: nothing in
// this file ships. Checked by migration/lint (tsc, strict).

export type ContentType = 'character' | 'script' | 'collection';
export type PageStatus = 'published' | 'draft' | 'deleted';

/** A page's stored "Who can edit" choice. '' is "not set"; 'closed' is "Only me". */
export type PublicEdit = '' | 'closed' | 'all' | 'all-but-ability' | 'tags' | 'suggest' | 'approved';
/** The choice in force once 'closed' has been read as nothing. */
export type EditMode = Exclude<PublicEdit, 'closed'>;
/** What one session may do to one page. Only the first five can write. */
export type EditPermission = '' | 'owner' | 'approved' | 'all' | 'all-but-ability' | 'tags' | 'suggest';

export interface Session { userId: number; username: string; isAdmin: boolean; }
export interface PageRow { owner_id: number | null; slug?: string; status?: PageStatus; data?: string | null; }

/** A page's JSON blob. Fields are added without a migration, so any key may be present. */
export interface PageData {
  publicEdit?: unknown;
  tags?: unknown;
  tagsBy?: unknown;
  [field: string]: unknown;
}

export interface Env { DB: any; SESSIONS: any; ART: any; ASSETS: any; AI?: any; [secret: string]: any; }
