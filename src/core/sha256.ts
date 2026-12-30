/** SHA-256 for the pure core. It also runs in the browser, where importing
 *  node:crypto put a 340 KB polyfill into the script every page loads. */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export const sha256Hex = (text: string): string => bytesToHex(sha256(utf8ToBytes(text)));
