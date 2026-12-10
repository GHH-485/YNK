import { createECDH } from 'node:crypto';

const subject = process.argv[2];
const contact = subject && (subject.startsWith('mailto:') || subject.startsWith('https:'));
if (!contact) {
  console.error('Usage: node scripts/generate-vapid.mjs mailto:admin@example.com');
  process.exit(1);
}

const pair = createECDH('prime256v1');
const publicKey = pair.generateKeys();
const privateKey = pair.getPrivateKey();
const paddedPrivateKey = Buffer.concat([Buffer.alloc(32 - privateKey.length), privateKey]);
console.log(`VAPID_PUBLIC_KEY=${publicKey.toString('base64url')}`);
console.log(`VAPID_PRIVATE_KEY=${paddedPrivateKey.toString('base64url')}`);
console.log(`VAPID_SUBJECT=${subject}`);
