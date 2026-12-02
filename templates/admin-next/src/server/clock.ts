import "server-only";
import { cache } from "react";

/** The request's "now", read once so every component on a page agrees on it. */
export const requestNow = cache(() => Date.now());
