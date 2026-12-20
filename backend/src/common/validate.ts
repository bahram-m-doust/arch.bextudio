import { badRequest } from './errors.ts';
import type { ErrorDetail } from '../helpers/response.ts';

/** Small declarative body validator: unknown fields are rejected, like a whitelisting DTO. */
export type Rule =
  | { type: 'string'; required?: boolean; min?: number; max?: number; pattern?: RegExp; enum?: readonly string[]; trim?: boolean; lower?: boolean }
  | { type: 'number'; required?: boolean; min?: number; max?: number; integer?: boolean }
  | { type: 'boolean'; required?: boolean }
  | { type: 'object'; required?: boolean }
  | { type: 'array'; required?: boolean; maxItems?: number };

export function validate<T extends Record<string, unknown>>(body: unknown, schema: Record<string, Rule>): T {
  const issues: ErrorDetail[] = [];
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Request body must be a JSON object');
  const input = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(input)) {
    if (!(key in schema)) issues.push({ field: key, message: 'Unknown field', code: 'unknown' });
  }
  for (const [field, rule] of Object.entries(schema)) {
    let value = input[field];
    if (value === undefined || value === null || value === '') {
      if (rule.required) issues.push({ field, message: 'Required', code: 'required' });
      continue;
    }
    if (rule.type === 'string') {
      if (typeof value !== 'string') { issues.push({ field, message: 'Must be text', code: 'type' }); continue; }
      if (rule.trim !== false) value = (value as string).trim();
      if (rule.lower) value = (value as string).toLowerCase();
      const text = value as string;
      if (rule.min !== undefined && text.length < rule.min) issues.push({ field, message: `Must be at least ${rule.min} characters`, code: 'min' });
      if (rule.max !== undefined && text.length > rule.max) issues.push({ field, message: `Must be at most ${rule.max} characters`, code: 'max' });
      if (rule.pattern && !rule.pattern.test(text)) issues.push({ field, message: 'Has an invalid format', code: 'pattern' });
      if (rule.enum && !rule.enum.includes(text)) issues.push({ field, message: `Must be one of: ${rule.enum.join(', ')}`, code: 'enum' });
    } else if (rule.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) { issues.push({ field, message: 'Must be a number', code: 'type' }); continue; }
      if (rule.integer && !Number.isInteger(value)) issues.push({ field, message: 'Must be a whole number', code: 'integer' });
      if (rule.min !== undefined && value < rule.min) issues.push({ field, message: `Must be at least ${rule.min}`, code: 'min' });
      if (rule.max !== undefined && value > rule.max) issues.push({ field, message: `Must be at most ${rule.max}`, code: 'max' });
    } else if (rule.type === 'boolean') {
      if (typeof value !== 'boolean') { issues.push({ field, message: 'Must be true or false', code: 'type' }); continue; }
    } else if (rule.type === 'object') {
      if (typeof value !== 'object' || Array.isArray(value)) { issues.push({ field, message: 'Must be an object', code: 'type' }); continue; }
    } else if (rule.type === 'array') {
      if (!Array.isArray(value)) { issues.push({ field, message: 'Must be a list', code: 'type' }); continue; }
      if (rule.maxItems !== undefined && value.length > rule.maxItems) issues.push({ field, message: `At most ${rule.maxItems} items`, code: 'maxItems' });
    }
    out[field] = value;
  }
  if (issues.length) throw badRequest('Validation failed', issues);
  return out as T;
}
