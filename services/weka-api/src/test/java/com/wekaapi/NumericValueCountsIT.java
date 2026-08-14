package com.wekaapi;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.javalin.testtools.JavalinTest;
import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Per-value frequencies for NUMERIC attributes (``valueCounts`` on attribute-stats/summary).
 *
 * WEKA only populates ``nominalCounts`` for nominal attributes, but the /domain "cast to
 * categories" preview needs raw per-value counts for a numeric column: that cast turns every
 * distinct value into its own category, and the rare-value merge threshold is defined on
 * these counts. Covers the three cases that shape the payload — an exact map for a
 * low-cardinality column, truncation above the cap, and absence when there is nothing to
 * count.
 */
public class NumericValueCountsIT {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir Path modelsDir;
    @TempDir Path dataDir;

    @Test
    public void low_cardinality_numeric_gets_an_exact_value_count_map() {
        // `score` holds 0 x5, 1 x3, 2 x1 — a tie-heavy shape like the real `balance` column.
        StringBuilder arff = new StringBuilder()
                .append("@relation tiny\n")
                .append("@attribute score numeric\n")
                .append("@attribute label {yes,no}\n")
                .append("@data\n");
        for (int i = 0; i < 5; i++) arff.append("0,yes\n");
        for (int i = 0; i < 3; i++) arff.append("1,no\n");
        arff.append("2,yes\n");

        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            upload(client, "tiny", arff.toString());
            try (Response r = get(client, "/datasets/tiny/attribute-stats?attribute=score")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                JsonNode counts = j.get("valueCounts");
                assertNotNull(counts, "numeric attribute should carry valueCounts");
                assertEquals(3, counts.size());
                assertEquals(5, counts.get("0.0").asInt());
                assertEquals(3, counts.get("1.0").asInt());
                assertEquals(1, counts.get("2.0").asInt());
                // Under the cap, so no truncation flag.
                assertNull(j.get("valueCountsTruncated"));
                // Counts must sum to the non-missing total.
                int total = 0;
                for (JsonNode c : counts) total += c.asInt();
                assertEquals(9, total);
            }
        });
    }

    @Test
    public void most_frequent_values_come_first() {
        // Ordering is what lets the frontend take a prefix and shade the rare tail.
        StringBuilder arff = new StringBuilder()
                .append("@relation ordered\n")
                .append("@attribute v numeric\n")
                .append("@data\n");
        arff.append("7\n");                                   // 1x  (rarest)
        for (int i = 0; i < 4; i++) arff.append("9\n");        // 4x  (most common)
        for (int i = 0; i < 2; i++) arff.append("8\n");        // 2x

        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            upload(client, "ordered", arff.toString());
            try (Response r = get(client, "/datasets/ordered/attribute-stats?attribute=v")) {
                assertEquals(200, r.code());
                JsonNode counts = MAPPER.readTree(r.body().string()).get("valueCounts");
                assertEquals(java.util.List.of("9.0", "8.0", "7.0"), fieldNamesOf(counts));
            }
        });
    }

    @Test
    public void high_cardinality_numeric_is_capped_and_flagged() {
        // 250 distinct values > the 200 cap: the map is truncated, the flag is set, and
        // `distinct` still reports the true total so the UI can say how many were dropped.
        StringBuilder arff = new StringBuilder()
                .append("@relation wide\n")
                .append("@attribute id numeric\n")
                .append("@data\n");
        for (int i = 0; i < 250; i++) arff.append(i).append("\n");

        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            upload(client, "wide", arff.toString());
            try (Response r = get(client, "/datasets/wide/attribute-stats?attribute=id")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(200, j.get("valueCounts").size(), "should cap at 200 values");
                assertTrue(j.get("valueCountsTruncated").asBoolean());
                assertEquals(250, j.get("distinct").asInt());
            }
        });
    }

    @Test
    public void all_missing_numeric_has_no_value_counts() {
        String arff = "@relation empty\n"
                + "@attribute v numeric\n"
                + "@attribute label {yes,no}\n"
                + "@data\n"
                + "?,yes\n?,no\n?,yes\n";

        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            upload(client, "empty", arff);
            try (Response r = get(client, "/datasets/empty/attribute-stats?attribute=v")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertNull(j.get("valueCounts"), "no non-missing values -> no map");
                assertEquals(3, j.get("missing").asInt());
            }
        });
    }

    @Test
    public void nominal_attributes_are_unaffected() {
        // Regression: nominal columns keep using nominalCounts, not the new field.
        String arff = "@relation nom\n"
                + "@attribute label {yes,no}\n"
                + "@data\n"
                + "yes\nno\nyes\n";

        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            upload(client, "nom", arff);
            try (Response r = get(client, "/datasets/nom/attribute-stats?attribute=label")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertNull(j.get("valueCounts"));
                assertEquals(2, j.get("nominalCounts").get("yes").asInt());
            }
        });
    }

    private static java.util.List<String> fieldNamesOf(JsonNode node) {
        java.util.List<String> names = new java.util.ArrayList<>();
        node.fieldNames().forEachRemaining(names::add);
        return names;
    }

    private static Response get(io.javalin.testtools.HttpClient client, String path) {
        Request req = new Request.Builder().url(client.getOrigin() + path).get().build();
        try {
            return client.getOkHttp().newCall(req).execute();
        } catch (java.io.IOException e) {
            throw new RuntimeException(e);
        }
    }

    private void upload(io.javalin.testtools.HttpClient client, String name, String arff)
            throws java.io.IOException {
        MultipartBody body = new MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("name", name)
                .addFormDataPart("file", name + ".arff",
                        RequestBody.create(arff.getBytes(StandardCharsets.UTF_8),
                                MediaType.parse("text/plain")))
                .build();
        Request req = new Request.Builder().url(client.getOrigin() + "/datasets").post(body).build();
        try (Response r = client.getOkHttp().newCall(req).execute()) {
            assertEquals(201, r.code(), r.body().string());
        }
    }
}
