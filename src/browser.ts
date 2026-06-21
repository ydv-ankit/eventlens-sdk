// IIFE entry point — assigns EventLens directly to window for <script> tag usage.
// Not part of the npm package (that uses src/index.ts directly).
import { EventLens } from "./index";

(window as unknown as Record<string, unknown>).EventLens = EventLens;
