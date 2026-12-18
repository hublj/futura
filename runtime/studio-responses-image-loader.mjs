import { register } from 'node:module';
import { realpathSync } from 'node:fs';

const packageRoot = process.env.PRIME_STUDIO_RESPONSES_IMAGE_PACKAGE;
// Inherited by Studio-owned daemons/workers and nested agents so every engine
// process that talks to an OpenAI Responses model shares the same conversion.
if (packageRoot)
  register('./studio-responses-image-hook.mjs', import.meta.url, {
    data: { packageRoot: realpathSync(packageRoot) },
  });