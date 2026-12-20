/** The one response shape of the API, for success and for errors. */

export interface PaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface ResponseMeta {
  requestId: string | null;
  timestamp: string;
  path: string;
  method: string;
  durationMs: number | null;
  pagination: PaginationMeta | null;
  sort?: unknown;
  filters?: unknown;
  search?: string | null;
}

export interface ErrorDetail {
  field?: string;
  message: string;
  code?: string;
}

export interface RequestContext {
  requestId: string | null;
  path: string;
  method: string;
  startedAt?: number;
}

export function paginationMeta(page: number, limit: number, totalItems: number): PaginationMeta {
  const totalPages = Math.ceil(totalItems / Math.max(1, limit));
  return { page, limit, totalItems, totalPages, hasNextPage: page < totalPages, hasPreviousPage: page > 1 && totalPages > 0 };
}

export class Paginated<T> {
  items: T[];
  pagination: PaginationMeta;
  list: { sort?: unknown; filters?: unknown; search?: string | null };
  constructor(items: T[], query: { page: number; limit: number; sort?: unknown; filters?: unknown; search?: string | null }, totalItems: number) {
    this.items = items;
    this.pagination = paginationMeta(query.page, query.limit, totalItems);
    this.list = { sort: query.sort, filters: query.filters, search: query.search };
  }
}

function meta(ctx: RequestContext, pagination: PaginationMeta | null, list: Paginated<unknown>['list'] = {}): ResponseMeta {
  const now = Date.now();
  const out: ResponseMeta = {
    requestId: ctx.requestId,
    timestamp: new Date(now).toISOString(),
    path: ctx.path,
    method: ctx.method,
    durationMs: ctx.startedAt === undefined ? null : Math.max(0, now - ctx.startedAt),
    pagination,
  };
  if (list.sort !== undefined) out.sort = list.sort;
  if (list.filters !== undefined) out.filters = list.filters;
  if (list.search !== undefined) out.search = list.search;
  return out;
}

export function successBody(data: unknown, ctx: RequestContext, statusCode = 200, message = 'OK') {
  if (data instanceof Paginated) {
    return { success: true, statusCode, message, data: data.items, error: null, meta: meta(ctx, data.pagination, data.list) };
  }
  return { success: true, statusCode, message, data: data ?? null, error: null, meta: meta(ctx, null) };
}

export function errorBody(ctx: RequestContext, statusCode: number, message: string, code: string, details: ErrorDetail[] = []) {
  return { success: false, statusCode, message, data: null, error: { code, details }, meta: meta(ctx, null) };
}
