# test-fixtures

Fixed inputs for machine-checkable tests (master §18).

- `weka-data/` — sample datasets imported with the WEKA service (`iris.arff`,
  flood/rainfall/river-flow CSVs). Useful for MCP contract tests and agent-test
  fixtures. **Not** the study datasets.
- `weka-models/` — pre-trained `.model` files with `.header`/`.kind` sidecars
  (e.g. `flood_j48.model`). Useful for prediction/diagnostics tests.
- (to add) fixed dataset summaries and frozen transcripts for agent + SPUR tests.
