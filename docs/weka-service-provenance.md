# WEKA service provenance

The WEKA Java API and TypeScript MCP server under `services/weka-api/` and
`services/weka-mcp/` were imported from a standalone repository. Their original
git history is preserved on GitHub and was intentionally dropped on import so
this dissertation lives in a single repository.

- Original remote: `git@github.com:iamademar/weka-api.git`
- Imported at commit `b95ed58` (main)

Original commit history (for the record):

```
b95ed58 Merge pull request #2 from iamademar/other_weka_features_to_api
49769ac Add clustering, association rules, attribute selection, and evaluation modes
e15116f Merge pull request #1 from iamademar/weka-visualizations
31d6780 Added transformations / preprocessing
44adf37 Remove security note from README
f4c7e8c Initial commit
```

Note: at import time the `mcp/` server was untracked in that repo (local only),
so `services/weka-mcp/` had no upstream history regardless.

## Relationship to Weka, and why this repository is GPL

Both imported services are original code written for this project. No Weka
source is vendored here — every Java file under `services/weka-api/src` declares
`package com.wekaapi`, and Weka enters only as a Maven coordinate resolved from
Maven Central at build time:

```xml
<dependency>
  <groupId>nz.ac.waikato.cms.weka</groupId>
  <artifactId>weka-dev</artifactId>
  <version>3.9.6</version>
</dependency>
```

Weka (<https://www.cs.waikato.ac.nz/ml/weka/>) is developed at the University of
Waikato and distributed under the GNU General Public License, version 2 or later.

The distinction matters for two reasons, and only one of them lets this
repository off the hook:

- The **source tree** contains no GPL'd code. Nothing in `apps/` links Weka —
  `apps/api` reaches `services/weka-api` over HTTP via `httpx`
  (`app/services/weka_api.py`, `app/services/weka_mcp.py`), and
  `services/weka-mcp` is a thin typed HTTP client that makes no changes to the
  Java backend.
- The **build outputs** do contain Weka. `maven-shade-plugin` merges every
  compile-scope dependency, Weka included, into
  `target/weka-api-0.1.0-shaded.jar`, and `services/weka-api/Dockerfile` copies
  that uber jar into the runtime image. Anyone running `mvn package` or
  `docker build` therefore produces an artifact that contains GPL'd Weka.

Because the artifacts this project is meant to be run as — the shaded jar and
the container image — convey Weka, the repository is licensed **GPL-2.0-or-later**
throughout. See `LICENSE` at the repository root.
