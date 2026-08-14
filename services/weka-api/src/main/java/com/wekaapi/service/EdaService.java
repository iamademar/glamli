package com.wekaapi.service;

import com.wekaapi.error.ApiException;
import com.wekaapi.util.AttributeTypes;
import com.wekaapi.util.SamplingUtil;
import weka.core.Attribute;
import weka.core.AttributeStats;
import weka.core.Instance;
import weka.core.Instances;
import weka.core.Utils;
import weka.experiment.Stats;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

public class EdaService {

    /**
     * How many distinct values {@code valueCounts} carries for a numeric attribute.
     * Bounds the persisted summary payload for high-cardinality columns (an identifier
     * column can have one distinct value per row); {@code valueCountsTruncated} flags when
     * the cap bit, and {@code distinct} still reports the true total.
     */
    private static final int VALUE_COUNTS_CAP = 200;

    private final DatasetService datasetService;

    public EdaService(DatasetService datasetService) {
        this.datasetService = datasetService;
    }

    public Map<String, Object> attributeStats(String datasetName, String attributeName) {
        Instances data = datasetService.load(datasetName);
        int idx = attributeIndex(data, attributeName);
        return statsForAttribute(data, idx);
    }

    public Map<String, Object> summary(String datasetName) {
        Instances data = datasetService.load(datasetName);
        List<Map<String, Object>> attrs = new ArrayList<>();
        for (int i = 0; i < data.numAttributes(); i++) {
            attrs.add(statsForAttribute(data, i));
        }
        return Map.of(
                "name", datasetName,
                "numInstances", data.numInstances(),
                "attributes", attrs,
                "classAttribute", data.classAttribute().name()
        );
    }

    public Map<String, Object> histogram(String datasetName, String attributeName, int bins, boolean groupByClass) {
        return histogram(datasetName, attributeName, bins, groupByClass, null, null);
    }

    /**
     * Binned counts for one attribute.
     *
     * <p>{@code lo}/{@code hi} optionally bin over a SUB-RANGE instead of the attribute's
     * full min–max. This exists for the /domain density stripe: an extreme outlier makes
     * equal-width bins over the full range crush the whole distribution into the first
     * couple of bins, so the client clips to a fence and asks for full resolution across
     * the part that's actually visible.
     *
     * <p>Rows outside an explicit range are NOT clamped into the edge bins (which is what
     * the full-range path does) — they are excluded and reported separately as
     * {@code belowCount}/{@code aboveCount}, so the caller can label the clipped tail
     * instead of reading it as a spike at the edge.
     */
    public Map<String, Object> histogram(String datasetName, String attributeName, int bins,
                                         boolean groupByClass, Double lo, Double hi) {
        Instances data = datasetService.load(datasetName);
        int idx = attributeIndex(data, attributeName);
        Attribute attr = data.attribute(idx);
        Attribute classAttr = data.classAttribute();
        boolean includeByClass = groupByClass && classAttr.isNominal() && classAttr.index() != idx;

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("attribute", attr.name());
        out.put("type", AttributeTypes.of(attr));

        int missing = 0;
        // Rows excluded by an explicit lo/hi range, and the range actually applied.
        int below = 0;
        int above = 0;
        Double rangeLo = null;
        Double rangeHi = null;
        List<Map<String, Object>> binList = new ArrayList<>();

        if (attr.isNominal()) {
            int n = attr.numValues();
            int[] counts = new int[n];
            int[][] byClass = includeByClass ? new int[n][classAttr.numValues()] : null;
            for (Instance inst : data) {
                if (inst.isMissing(idx)) { missing++; continue; }
                int v = (int) inst.value(idx);
                counts[v]++;
                if (byClass != null && !inst.classIsMissing()) {
                    byClass[v][(int) inst.classValue()]++;
                }
            }
            for (int i = 0; i < n; i++) {
                Map<String, Object> b = new LinkedHashMap<>();
                b.put("value", attr.value(i));
                b.put("count", counts[i]);
                if (byClass != null) b.put("byClass", labelCounts(classAttr, byClass[i]));
                binList.add(b);
            }
        } else if (attr.isNumeric()) {
            AttributeStats stats = data.attributeStats(idx);
            Stats numeric = stats.numericStats;
            double min = numeric == null ? 0.0 : numeric.min;
            double max = numeric == null ? 1.0 : numeric.max;
            if (Double.isNaN(min) || Double.isNaN(max) || max <= min) {
                max = min + 1.0;
            }
            // An explicit, well-formed range replaces the derived one; anything else falls
            // back to the full range rather than failing the request.
            boolean ranged = lo != null && hi != null && hi > lo;
            if (ranged) {
                min = lo;
                max = hi;
            }
            int b = Math.max(1, bins);
            double width = (max - min) / b;
            int[] counts = new int[b];
            int[][] byClass = includeByClass ? new int[b][classAttr.numValues()] : null;
            for (Instance inst : data) {
                if (inst.isMissing(idx)) { missing++; continue; }
                double v = inst.value(idx);
                // Outside an explicit range: count it in the tail, never in an edge bin.
                if (ranged && v < min) { below++; continue; }
                if (ranged && v > max) { above++; continue; }
                int bin = (int) Math.floor((v - min) / width);
                if (bin >= b) bin = b - 1;
                if (bin < 0) bin = 0;
                counts[bin]++;
                if (byClass != null && !inst.classIsMissing()) {
                    byClass[bin][(int) inst.classValue()]++;
                }
            }
            if (ranged) {
                rangeLo = min;
                rangeHi = max;
            }
            for (int i = 0; i < b; i++) {
                Map<String, Object> bin = new LinkedHashMap<>();
                bin.put("lo", round(min + i * width));
                bin.put("hi", round(min + (i + 1) * width));
                bin.put("count", counts[i]);
                if (byClass != null) bin.put("byClass", labelCounts(classAttr, byClass[i]));
                binList.add(bin);
            }
        } else {
            throw new ApiException(400, "INVALID_ATTRIBUTE",
                    "histogram only supported for numeric or nominal attributes");
        }

        out.put("bins", binList);
        out.put("missing", missing);
        // Only present when a range was actually applied, so an unranged response is
        // byte-identical to what callers saw before.
        if (rangeLo != null) {
            out.put("rangeLo", round(rangeLo));
            out.put("rangeHi", round(rangeHi));
            out.put("belowCount", below);
            out.put("aboveCount", above);
        }
        if (includeByClass) {
            List<String> classLabels = new ArrayList<>(classAttr.numValues());
            for (int i = 0; i < classAttr.numValues(); i++) classLabels.add(classAttr.value(i));
            out.put("classLabels", classLabels);
        }
        return out;
    }

    public Map<String, Object> scatter(String datasetName, String xName, String yName,
                                       int sample, boolean jitter, long seed) {
        Instances data = datasetService.load(datasetName);
        int xi = attributeIndex(data, xName);
        int yi = attributeIndex(data, yName);
        Attribute xa = data.attribute(xi);
        Attribute ya = data.attribute(yi);
        Attribute classAttr = data.classAttribute();
        boolean hasClass = classAttr.isNominal();

        int total = data.numInstances();
        int s = SamplingUtil.clampSampleSize(sample);
        int[] indices = SamplingUtil.sampleIndices(total, s, seed);

        Random rng = new Random(seed);
        List<Map<String, Object>> points = new ArrayList<>(indices.length);
        for (int i : indices) {
            Instance inst = data.instance(i);
            if (inst.isMissing(xi) || inst.isMissing(yi)) continue;
            Map<String, Object> p = new LinkedHashMap<>();
            p.put("x", coord(xa, inst.value(xi), jitter, rng));
            p.put("y", coord(ya, inst.value(yi), jitter, rng));
            if (xa.isNominal()) p.put("xLabel", xa.value((int) inst.value(xi)));
            if (ya.isNominal()) p.put("yLabel", ya.value((int) inst.value(yi)));
            if (hasClass && !inst.classIsMissing()) {
                p.put("class", classAttr.value((int) inst.classValue()));
            }
            points.add(p);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("x", xa.name());
        out.put("y", ya.name());
        out.put("xType", AttributeTypes.of(xa));
        out.put("yType", AttributeTypes.of(ya));
        out.put("classAttribute", classAttr.name());
        out.put("totalInstances", total);
        out.put("sampled", points.size());
        out.put("points", points);
        return out;
    }

    public Map<String, Object> scatterMatrix(String datasetName, List<String> attributes, int sample, long seed) {
        Instances data = datasetService.load(datasetName);
        if (attributes == null || attributes.isEmpty()) {
            attributes = new ArrayList<>();
            int max = Math.min(4, data.numAttributes() - 1);
            for (int i = 0; i < max; i++) attributes.add(data.attribute(i).name());
        }
        if (attributes.size() > 6) {
            attributes = new ArrayList<>(attributes.subList(0, 6));
        }
        int[] idxs = new int[attributes.size()];
        for (int i = 0; i < attributes.size(); i++) {
            idxs[i] = attributeIndex(data, attributes.get(i));
        }

        Attribute classAttr = data.classAttribute();
        boolean hasClass = classAttr.isNominal();
        int total = data.numInstances();
        int s = SamplingUtil.clampSampleSize(sample);
        int[] indices = SamplingUtil.sampleIndices(total, s, seed);

        List<Map<String, Object>> pairs = new ArrayList<>();
        for (int a = 0; a < idxs.length; a++) {
            for (int b = a + 1; b < idxs.length; b++) {
                Attribute xa = data.attribute(idxs[a]);
                Attribute ya = data.attribute(idxs[b]);
                List<Map<String, Object>> points = new ArrayList<>();
                for (int i : indices) {
                    Instance inst = data.instance(i);
                    if (inst.isMissing(idxs[a]) || inst.isMissing(idxs[b])) continue;
                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("x", inst.value(idxs[a]));
                    p.put("y", inst.value(idxs[b]));
                    if (hasClass && !inst.classIsMissing()) {
                        p.put("class", classAttr.value((int) inst.classValue()));
                    }
                    points.add(p);
                }
                Map<String, Object> pair = new LinkedHashMap<>();
                pair.put("x", xa.name());
                pair.put("y", ya.name());
                pair.put("points", points);
                pairs.add(pair);
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("attributes", attributes);
        out.put("classAttribute", classAttr.name());
        out.put("totalInstances", total);
        out.put("sampled", Math.min(s, total));
        out.put("pairs", pairs);
        return out;
    }

    /**
     * Per-bin statistics of the (numeric) target for one feature — the regression
     * counterpart of {@link #histogram} with {@code groupBy=class}. Powers the Run page
     * §05 "attention" deviation bars: for each bin of {@code attributeName}, the mean and
     * inter-quartile range of the target within that bin, plus the overall target mean
     * (the deviation-bar centre) and the feature's variance share (correlation ratio
     * η² — how much of the target's variance this feature's binning explains, the
     * "% of the spread" header).
     *
     * Requires a numeric class attribute (regression). Numeric features are binned into
     * {@code bins} equal-width slices over their min–max; nominal features get one bin per
     * value. A bin with no rows is still emitted (count 0, null stats) so the frontend's
     * bin list is stable.
     */
    public Map<String, Object> attributeTargetStats(String datasetName, String attributeName, int bins) {
        Instances data = datasetService.load(datasetName);
        int idx = attributeIndex(data, attributeName);
        Attribute attr = data.attribute(idx);
        Attribute classAttr = data.classAttribute();
        if (!classAttr.isNumeric()) {
            throw new ApiException(400, "INVALID_ATTRIBUTE",
                    "attribute-target-stats requires a numeric target (regression datasets only)");
        }
        if (classAttr.index() == idx) {
            throw new ApiException(400, "INVALID_ATTRIBUTE",
                    "attribute-target-stats cannot bin the target against itself");
        }

        // Overall target mean/variance over rows where BOTH the feature and target are
        // present — the same population the bins are computed over, so η² is consistent.
        List<Double> allTargets = new ArrayList<>();
        for (Instance inst : data) {
            if (inst.isMissing(idx) || inst.classIsMissing()) continue;
            allTargets.add(inst.classValue());
        }
        double overallMean = mean(allTargets);
        double totalSS = sumSquaredDeviations(allTargets, overallMean);

        // Assign each usable row to a bin, collecting that bin's target values.
        List<Map<String, Object>> binMeta = new ArrayList<>();
        List<List<Double>> binTargets = new ArrayList<>();
        int missing = 0;

        if (attr.isNominal()) {
            int n = attr.numValues();
            for (int i = 0; i < n; i++) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("value", attr.value(i));
                binMeta.add(m);
                binTargets.add(new ArrayList<>());
            }
            for (Instance inst : data) {
                if (inst.isMissing(idx) || inst.classIsMissing()) { missing++; continue; }
                binTargets.get((int) inst.value(idx)).add(inst.classValue());
            }
        } else if (attr.isNumeric()) {
            AttributeStats stats = data.attributeStats(idx);
            Stats numeric = stats.numericStats;
            double min = numeric == null ? 0.0 : numeric.min;
            double max = numeric == null ? 1.0 : numeric.max;
            if (Double.isNaN(min) || Double.isNaN(max) || max <= min) {
                max = min + 1.0;
            }
            int b = Math.max(1, bins);
            double width = (max - min) / b;
            for (int i = 0; i < b; i++) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("lo", round(min + i * width));
                m.put("hi", round(min + (i + 1) * width));
                binMeta.add(m);
                binTargets.add(new ArrayList<>());
            }
            for (Instance inst : data) {
                if (inst.isMissing(idx) || inst.classIsMissing()) { missing++; continue; }
                int bin = (int) Math.floor((inst.value(idx) - min) / width);
                if (bin >= b) bin = b - 1;
                if (bin < 0) bin = 0;
                binTargets.get(bin).add(inst.classValue());
            }
        } else {
            throw new ApiException(400, "INVALID_ATTRIBUTE",
                    "attribute-target-stats only supported for numeric or nominal features");
        }

        // Between-group sum of squares = Σ n_bin * (mean_bin − overallMean)²; η² is its
        // share of the total. Emit per-bin mean + quartiles alongside.
        double betweenSS = 0.0;
        List<Map<String, Object>> binList = new ArrayList<>(binMeta.size());
        for (int i = 0; i < binMeta.size(); i++) {
            List<Double> targets = binTargets.get(i);
            Map<String, Object> bin = new LinkedHashMap<>(binMeta.get(i));
            bin.put("count", targets.size());
            if (targets.isEmpty()) {
                bin.put("targetMean", null);
                bin.put("q1", null);
                bin.put("q3", null);
            } else {
                double binMean = mean(targets);
                betweenSS += targets.size() * (binMean - overallMean) * (binMean - overallMean);
                double[] sorted = targets.stream().mapToDouble(Double::doubleValue).sorted().toArray();
                bin.put("targetMean", round(binMean));
                bin.put("q1", round(quantile(sorted, 0.25)));
                bin.put("q3", round(quantile(sorted, 0.75)));
            }
            binList.add(bin);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("attribute", attr.name());
        out.put("type", AttributeTypes.of(attr));
        out.put("target", classAttr.name());
        out.put("targetMean", round(overallMean));
        out.put("spreadShare", totalSS > 0 ? round(betweenSS / totalSS) : 0.0);
        out.put("bins", binList);
        out.put("missing", missing);
        return out;
    }

    /**
     * A sample of real rows matching a single-feature bin predicate — the example-rows
     * modal behind each §05 "attention" bin. The predicate is either a numeric
     * {@code [lo, hi)} slice (upper-inclusive on the very last bin's boundary so the max
     * value is never dropped) or a nominal {@code value} match. Returns each matched row
     * as {@code {column: value}} using display-formatted values, plus the class attribute
     * name so the caller can chip the outcome/target column.
     *
     * Sampling reuses {@link SamplingUtil} exactly like {@link #scatter}: reservoir over
     * the matched rows, capped at {@code sample}, deterministic for a given {@code seed}.
     */
    public Map<String, Object> datasetRows(String datasetName, String attributeName,
                                           Double lo, Double hi, String value,
                                           int sample, long seed) {
        Instances data = datasetService.load(datasetName);
        int idx = attributeIndex(data, attributeName);
        Attribute attr = data.attribute(idx);
        boolean numericPredicate = lo != null && hi != null;
        if (numericPredicate == (value != null)) {
            throw new ApiException(400, "BAD_REQUEST",
                    "provide either 'lo'+'hi' (numeric) or 'value' (nominal), not both");
        }
        int nominalValue = -1;
        if (value != null) {
            nominalValue = attr.indexOfValue(value);
            if (nominalValue < 0) {
                throw new ApiException(400, "INVALID_ATTRIBUTE",
                        "value not found for attribute " + attr.name() + ": " + value);
            }
        }
        // The numeric max sits on the last bin's upper edge; include it so a top-bin query
        // ("Over 4 min") returns the maximum-valued rows rather than silently dropping them.
        double datasetMax = attr.isNumeric() ? data.attributeStats(idx).numericStats.max : 0.0;

        List<Integer> matched = new ArrayList<>();
        for (int r = 0; r < data.numInstances(); r++) {
            Instance inst = data.instance(r);
            if (inst.isMissing(idx)) continue;
            double v = inst.value(idx);
            boolean hit;
            if (numericPredicate) {
                boolean topInclusive = hi >= datasetMax;
                hit = v >= lo && (topInclusive ? v <= hi : v < hi);
            } else {
                hit = (int) v == nominalValue;
            }
            if (hit) matched.add(r);
        }

        int s = SamplingUtil.clampSampleSize(sample);
        int[] pick = SamplingUtil.sampleIndices(matched.size(), s, seed);
        List<Map<String, Object>> rows = new ArrayList<>(pick.length);
        for (int p : pick) {
            Instance inst = data.instance(matched.get(p));
            Map<String, Object> row = new LinkedHashMap<>();
            for (int a = 0; a < data.numAttributes(); a++) {
                Attribute col = data.attribute(a);
                if (inst.isMissing(a)) {
                    row.put(col.name(), null);
                } else if (col.isNominal()) {
                    row.put(col.name(), col.value((int) inst.value(a)));
                } else {
                    row.put(col.name(), round(inst.value(a)));
                }
            }
            rows.add(row);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("attribute", attr.name());
        out.put("classAttribute", data.classAttribute().name());
        out.put("matched", matched.size());
        out.put("sampled", rows.size());
        out.put("rows", rows);
        return out;
    }

    private static double mean(List<Double> values) {
        if (values.isEmpty()) return Double.NaN;
        double sum = 0.0;
        for (double v : values) sum += v;
        return sum / values.size();
    }

    private static double sumSquaredDeviations(List<Double> values, double mean) {
        double ss = 0.0;
        for (double v : values) ss += (v - mean) * (v - mean);
        return ss;
    }

    private static double coord(Attribute attr, double raw, boolean jitter, Random rng) {
        if (attr.isNominal() && jitter) {
            return raw + (rng.nextGaussian() * 0.05);
        }
        return raw;
    }

    private static Map<String, Integer> labelCounts(Attribute classAttr, int[] counts) {
        Map<String, Integer> m = new LinkedHashMap<>();
        for (int i = 0; i < counts.length; i++) m.put(classAttr.value(i), counts[i]);
        return m;
    }

    private static int attributeIndex(Instances data, String name) {
        if (name == null || name.isBlank()) {
            throw new ApiException(400, "BAD_REQUEST", "attribute name is required");
        }
        Attribute a = data.attribute(name);
        if (a == null) {
            throw new ApiException(400, "INVALID_ATTRIBUTE",
                    "attribute not found on dataset: " + name);
        }
        return a.index();
    }

    private static Map<String, Object> statsForAttribute(Instances data, int idx) {
        Attribute attr = data.attribute(idx);
        AttributeStats stats = data.attributeStats(idx);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("name", attr.name());
        out.put("type", AttributeTypes.of(attr));
        out.put("count", stats.totalCount);
        out.put("missing", stats.missingCount);
        out.put("distinct", stats.distinctCount);
        out.put("unique", stats.uniqueCount);

        if (attr.isNumeric() && stats.numericStats != null) {
            Stats n = stats.numericStats;
            Map<String, Object> num = new LinkedHashMap<>();
            num.put("min", round(n.min));
            num.put("max", round(n.max));
            num.put("mean", round(n.mean));
            num.put("stdDev", round(n.stdDev));
            num.put("sum", round(n.sum));
            // Full-dataset quartiles + 1.5*IQR outlier count. WEKA's AttributeStats
            // does not expose quantiles, so compute them over the whole column here.
            // The quantile formula (linear interpolation on (n-1)*q) and the 1.5*IQR
            // fences mirror the frontend's numericStats() exactly, so preview-based
            // and full-dataset outlier definitions agree.
            double[] sorted = sortedNonMissingValues(data, idx);
            if (sorted.length > 0) {
                double q1 = quantile(sorted, 0.25);
                double median = quantile(sorted, 0.50);
                double q3 = quantile(sorted, 0.75);
                double iqr = q3 - q1;
                double loFence = q1 - 1.5 * iqr;
                double hiFence = q3 + 1.5 * iqr;
                int outlierCount = 0;
                for (double v : sorted) {
                    if (v < loFence || v > hiFence) outlierCount++;
                }
                num.put("q1", round(q1));
                num.put("median", round(median));
                num.put("q3", round(q3));
                num.put("outlierCount", outlierCount);

                // Per-value frequencies for a NUMERIC column. WEKA only populates
                // nominalCounts for nominal attributes, but the /domain "cast to
                // categories" preview needs to know how often each raw value occurs —
                // that cast turns every distinct value into its own category, and the
                // rare-value merge threshold is defined on these counts.
                // Capped to the most frequent VALUE_COUNTS_CAP values: rare values (what
                // the merge control targets) live in the tail, `distinct - cap` recovers
                // how many were dropped, and the cap keeps an ID-like column from bloating
                // the per-dataset JSONB this payload is persisted into.
                Map<String, Object> valueCounts = topValueCounts(sorted);
                if (!valueCounts.isEmpty()) {
                    out.put("valueCounts", valueCounts);
                    if (stats.distinctCount > VALUE_COUNTS_CAP) {
                        out.put("valueCountsTruncated", true);
                    }
                }
            }
            out.put("numeric", num);
        }
        if (attr.isNominal() && stats.nominalCounts != null) {
            Map<String, Integer> counts = new LinkedHashMap<>();
            for (int i = 0; i < attr.numValues(); i++) {
                counts.put(attr.value(i), stats.nominalCounts[i]);
            }
            out.put("nominalCounts", counts);
        }
        return out;
    }

    private static double round(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return v;
        return Math.round(v * 10000.0) / 10000.0;
    }

    /**
     * The most frequent distinct values of a sorted numeric column, as value → count.
     *
     * Walks the already-sorted array counting runs (no second sort of the data), then keeps
     * the {@link #VALUE_COUNTS_CAP} highest counts. Ties in frequency are broken by the
     * smaller value so the output is deterministic for a given column — the payload is
     * persisted, and a stable result keeps re-profiling from producing spurious diffs.
     *
     * Keys are formatted with {@link #round} so they match the numeric stats' precision and
     * read as the value the user sees ("0" not "0.0000000001").
     */
    private static Map<String, Object> topValueCounts(double[] sorted) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (sorted.length == 0) return out;

        List<double[]> runs = new ArrayList<>(); // [value, count]
        double current = sorted[0];
        long count = 0;
        for (double v : sorted) {
            if (v == current) {
                count++;
            } else {
                runs.add(new double[] {current, count});
                current = v;
                count = 1;
            }
        }
        runs.add(new double[] {current, count});

        // Most frequent first; ties by smaller value.
        runs.sort((a, b) -> {
            int byCount = Double.compare(b[1], a[1]);
            return byCount != 0 ? byCount : Double.compare(a[0], b[0]);
        });

        int limit = Math.min(runs.size(), VALUE_COUNTS_CAP);
        for (int i = 0; i < limit; i++) {
            double[] run = runs.get(i);
            out.put(String.valueOf(round(run[0])), (long) run[1]);
        }
        return out;
    }

    /** All non-missing values of a numeric attribute across the full dataset, sorted ascending. */
    private static double[] sortedNonMissingValues(Instances data, int idx) {
        int nRows = data.numInstances();
        double[] buf = new double[nRows];
        int k = 0;
        for (int r = 0; r < nRows; r++) {
            double v = data.instance(r).value(idx);
            if (!Utils.isMissingValue(v)) buf[k++] = v;
        }
        double[] out = java.util.Arrays.copyOf(buf, k);
        java.util.Arrays.sort(out);
        return out;
    }

    /**
     * Linear-interpolation quantile on a sorted array, matching the frontend's
     * quantile() in explore-stats.ts: pos = (n-1)*q, interpolate between neighbours.
     * Caller guarantees {@code sorted.length > 0}.
     */
    private static double quantile(double[] sorted, double q) {
        double pos = (sorted.length - 1) * q;
        int lo = (int) Math.floor(pos);
        int hi = (int) Math.ceil(pos);
        if (lo == hi) return sorted[lo];
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
    }

    // unused but kept for future filter integration
    @SuppressWarnings("unused")
    private static double safeMissing(double v) {
        return Utils.isMissingValue(v) ? Double.NaN : v;
    }
}
