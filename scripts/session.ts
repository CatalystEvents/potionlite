import { bytesToHex } from "@noble/hashes/utils.js";
const id = Number(Bun.argv[2]);
if (!Number.isSafeInteger(id) || id < 1)
  throw Error("Expected a positive user ID");
const token = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const hash = new Bun.CryptoHasher("sha256").update(token).digest("hex");
console.error("Private 8-hour access token:", token);
console.log(
  `INSERT INTO sessions(token_hash,user_id,expires_at) VALUES('${hash}',${id},datetime('now','+8 hours'));`,
);
