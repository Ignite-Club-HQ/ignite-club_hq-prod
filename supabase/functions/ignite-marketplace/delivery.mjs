import { randomBytes } from 'node:crypto';

// Run only in the trusted delivery worker. Inject the authenticated verifier
// actor and a private, plain-text mail transport. Never return or log secrets.
export async function deliverBusinessCode(id, verifier, send) {
  if (!/^[1-9][0-9]{0,2}$/.test(id)) throw new Error('Invalid business ID');
  const code = randomBytes(16).toString('hex');
  const address = await verifier.issue_code(id, code);
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(address))
    throw new Error('Unsupported address');
  await send({
    to: address,
    subject: 'Verify your Ignite business contact',
    text: `Enter this code for business #${id} in the Ignite business workspace within 15 minutes.\n\n${code}\n\nIf you did not request this, ignore this message.`
  });
}
