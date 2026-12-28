// Private child of Land: keep the synchronous hooks inside one cancellable
// process group. Only the parent decides whether the result permits landing.
import { prePushResult, rejectedMessages } from "../commits/check.mjs";

const [base, tip] = process.argv.slice(2);
const root = process.cwd();
const messages = rejectedMessages([`${base}..${tip}`], root);
const prePush = prePushResult(base, tip, root);
console.log(JSON.stringify({ base, tip, messages, prePush }));
