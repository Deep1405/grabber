import crypto from 'node:crypto';

export function newId() {
  return crypto.randomBytes(18).toString('base64url');
}
