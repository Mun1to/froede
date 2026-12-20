// What the service worker needs from the workspace packages, in one file: the
// HTML splicing the companion uses too, and the same message check (zod) so a
// loose file gets exactly the same allowlists as a project.
export * from "froede-html-edit";
export { ClientMessage } from "froede-protocol";
