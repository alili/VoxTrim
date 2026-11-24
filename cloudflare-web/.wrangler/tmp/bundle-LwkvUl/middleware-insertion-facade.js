				import worker, * as OTHER_EXPORTS from "/Users/nemo/.gemini/antigravity/scratch/podcraft-studio/cloudflare-web/.wrangler/tmp/pages-TIIJOf/functionsWorker-0.5763153255725145.mjs";
				import * as __MIDDLEWARE_0__ from "/usr/local/lib/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts";
import * as __MIDDLEWARE_1__ from "/usr/local/lib/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts";
				
				worker.middleware = [
					__MIDDLEWARE_0__.default,__MIDDLEWARE_1__.default,
					...(worker.middleware ?? []),
				].filter(Boolean);
				
				export * from "/Users/nemo/.gemini/antigravity/scratch/podcraft-studio/cloudflare-web/.wrangler/tmp/pages-TIIJOf/functionsWorker-0.5763153255725145.mjs";
				export default worker;