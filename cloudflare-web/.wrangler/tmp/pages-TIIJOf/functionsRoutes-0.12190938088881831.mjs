import { onRequest as ____path___ts_onRequest } from "/Users/nemo/.gemini/antigravity/scratch/podcraft-studio/cloudflare-web/functions/[[path]].ts"

export const routes = [
    {
      routePath: "/:path*",
      mountPath: "/",
      method: "",
      middlewares: [],
      modules: [____path___ts_onRequest],
    },
  ]