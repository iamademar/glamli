import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./design-system/index.css";
import { setUnauthorizedHandler } from "./api/client";
import { Providers, queryClient } from "./app/providers";
import { router } from "./app/router";

// A 401 on any app endpoint means the cookie session died mid-use (expired or
// revoked elsewhere): drop all cached data and bounce to /welcome, the anonymous
// entry point. Registered here (not in client.ts) to avoid a client↔router
// import cycle.
setUnauthorizedHandler(() => {
  queryClient.clear();
  void router.navigate("/welcome");
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  </React.StrictMode>,
);
