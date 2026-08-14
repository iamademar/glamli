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

import java.io.InputStream;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;

public class EdaIT {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir Path modelsDir;
    @TempDir Path dataDir;

    @Test
    public void all_eda_endpoints_work_on_iris() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIris(client);

            // attribute-stats numeric
            try (Response r = get(client, "/datasets/iris/attribute-stats?attribute=petallength")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals("petallength", j.get("name").asText());
                assertEquals("numeric", j.get("type").asText());
                assertEquals(150, j.get("count").asInt());
                JsonNode numeric = j.get("numeric");
                assertNotNull(numeric);
                assertTrue(numeric.get("max").asDouble() > numeric.get("min").asDouble());
                // Full-dataset quartiles + outlier count (computed over all 150 rows).
                double q1 = numeric.get("q1").asDouble();
                double median = numeric.get("median").asDouble();
                double q3 = numeric.get("q3").asDouble();
                assertTrue(q1 <= median && median <= q3, "expected q1 <= median <= q3");
                assertTrue(q1 >= numeric.get("min").asDouble() && q3 <= numeric.get("max").asDouble());
                assertNotNull(numeric.get("outlierCount"));
                assertTrue(numeric.get("outlierCount").asInt() >= 0);
            }

            // attribute-stats nominal
            try (Response r = get(client, "/datasets/iris/attribute-stats?attribute=class")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals("nominal", j.get("type").asText());
                JsonNode counts = j.get("nominalCounts");
                assertEquals(50, counts.get("Iris-setosa").asInt());
            }

            // summary
            try (Response r = get(client, "/datasets/iris/summary")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(150, j.get("numInstances").asInt());
                assertEquals(5, j.get("attributes").size());
            }

            // histogram numeric with byClass
            try (Response r = get(client, "/datasets/iris/histogram?attribute=petallength&bins=5&groupBy=class")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(5, j.get("bins").size());
                JsonNode firstBin = j.get("bins").get(0);
                assertNotNull(firstBin.get("byClass"));
                int total = 0;
                for (JsonNode b : j.get("bins")) total += b.get("count").asInt();
                assertEquals(150, total);
            }

            // histogram nominal
            try (Response r = get(client, "/datasets/iris/histogram?attribute=class")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(3, j.get("bins").size());
            }

            // histogram over an explicit sub-range: bins span exactly the requested range,
            // and rows outside it are reported separately rather than clamped into the
            // edge bins (petallength runs 1.0-6.9, so both tails are non-empty).
            try (Response r = get(client, "/datasets/iris/histogram?attribute=petallength&bins=6&lo=2&hi=5")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(6, j.get("bins").size());
                assertEquals(2.0, j.get("rangeLo").asDouble(), 1e-9);
                assertEquals(5.0, j.get("rangeHi").asDouble(), 1e-9);
                assertEquals(2.0, j.get("bins").get(0).get("lo").asDouble(), 1e-9);
                assertEquals(5.0, j.get("bins").get(5).get("hi").asDouble(), 1e-9);

                int binned = 0;
                for (JsonNode b : j.get("bins")) binned += b.get("count").asInt();
                int below = j.get("belowCount").asInt();
                int above = j.get("aboveCount").asInt();
                assertTrue(below > 0, "iris has petallength values below 2.0");
                assertTrue(above > 0, "iris has petallength values above 5.0");
                // Nothing is lost and nothing is double-counted.
                assertEquals(150, binned + below + above);
            }

            // An unranged request is unchanged: no range keys at all.
            try (Response r = get(client, "/datasets/iris/histogram?attribute=petallength&bins=4")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertNull(j.get("rangeLo"));
                assertNull(j.get("aboveCount"));
                int total = 0;
                for (JsonNode b : j.get("bins")) total += b.get("count").asInt();
                assertEquals(150, total);
            }

            // A malformed range is rejected before it can mis-bin anything.
            try (Response r = get(client, "/datasets/iris/histogram?attribute=petallength&lo=5&hi=2")) {
                assertEquals(400, r.code());
            }
            try (Response r = get(client, "/datasets/iris/histogram?attribute=petallength&lo=2")) {
                assertEquals(400, r.code());
            }

            // scatter
            try (Response r = get(client, "/datasets/iris/scatter?x=petallength&y=petalwidth&sample=200")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(150, j.get("totalInstances").asInt());
                assertTrue(j.get("points").size() > 0);
                assertNotNull(j.get("points").get(0).get("class"));
            }

            // scatter-matrix
            try (Response r = get(client, "/datasets/iris/scatter-matrix?attributes=sepallength,sepalwidth,petallength&sample=100")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(3, j.get("pairs").size());
            }

            // rows: numeric range predicate returns the matching sample with the class named.
            try (Response r = get(client, "/datasets/iris/rows?attribute=petallength&lo=1&hi=2&sample=50")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals("petallength", j.get("attribute").asText());
                assertEquals("class", j.get("classAttribute").asText());
                assertTrue(j.get("matched").asInt() > 0);
                assertEquals(j.get("sampled").asInt(), j.get("rows").size());
                // Every returned row's petallength is inside the requested [1, 2) slice
                // (iris setosa petals sit here), and the row carries every column.
                for (JsonNode row : j.get("rows")) {
                    double v = row.get("petallength").asDouble();
                    assertTrue(v >= 1.0 && v <= 2.0, "row outside the requested range: " + v);
                    assertNotNull(row.get("class"));
                }
            }

            // rows: nominal value predicate.
            try (Response r = get(client, "/datasets/iris/rows?attribute=class&value=Iris-setosa")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals(50, j.get("matched").asInt());
                for (JsonNode row : j.get("rows")) {
                    assertEquals("Iris-setosa", row.get("class").asText());
                }
            }

            // rows: giving both / neither predicate is a 400.
            try (Response r = get(client, "/datasets/iris/rows?attribute=petallength&lo=1&hi=2&value=x")) {
                assertEquals(400, r.code());
            }
            try (Response r = get(client, "/datasets/iris/rows?attribute=petallength")) {
                assertEquals(400, r.code());
            }

            // invalid attribute
            try (Response r = get(client, "/datasets/iris/attribute-stats?attribute=nonexistent")) {
                assertEquals(400, r.code());
                String body = r.body().string();
                assertTrue(body.contains("INVALID_ATTRIBUTE"));
            }

            // attribute-target-stats requires a NUMERIC target — iris's class is nominal.
            try (Response r = get(client, "/datasets/iris/attribute-target-stats?attribute=petallength")) {
                assertEquals(400, r.code());
                assertTrue(r.body().string().contains("INVALID_ATTRIBUTE"));
            }
        });
    }

    @Test
    public void attribute_target_stats_on_a_regression_dataset() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            upload(client, "cpu", "cpu.numeric.arff");

            // Per-bin target mean/IQR + overall mean + variance share (η²) for a numeric
            // feature against the numeric target (cpu's class is the performance number).
            try (Response r = get(client, "/datasets/cpu/attribute-target-stats?attribute=MMAX&bins=3")) {
                assertEquals(200, r.code());
                JsonNode j = MAPPER.readTree(r.body().string());
                assertEquals("MMAX", j.get("attribute").asText());
                assertEquals("class", j.get("target").asText());
                assertNotNull(j.get("targetMean"));
                double spread = j.get("spreadShare").asDouble();
                assertTrue(spread >= 0.0 && spread <= 1.0, "η² out of [0,1]: " + spread);
                assertEquals(3, j.get("bins").size());
                // A populated bin carries a mean and quartiles; the whole column is covered.
                int total = 0;
                boolean sawStats = false;
                for (JsonNode b : j.get("bins")) {
                    total += b.get("count").asInt();
                    if (b.get("count").asInt() > 0) {
                        assertNotNull(b.get("targetMean"));
                        assertTrue(b.get("q1").asDouble() <= b.get("q3").asDouble());
                        sawStats = true;
                    }
                }
                assertTrue(sawStats);
                // Every non-missing row lands in exactly one bin — total matches the count.
                try (Response s = get(client, "/datasets/cpu/summary")) {
                    int rows = MAPPER.readTree(s.body().string()).get("numInstances").asInt();
                    assertEquals(rows, total);
                }
            }

            // Binning the target against itself is rejected.
            try (Response r = get(client, "/datasets/cpu/attribute-target-stats?attribute=class")) {
                assertEquals(400, r.code());
            }
        });
    }

    private static Response get(io.javalin.testtools.HttpClient client, String path) {
        Request req = new Request.Builder().url(client.getOrigin() + path).get().build();
        try {
            return client.getOkHttp().newCall(req).execute();
        } catch (java.io.IOException e) {
            throw new RuntimeException(e);
        }
    }

    private void uploadIris(io.javalin.testtools.HttpClient client) throws java.io.IOException {
        upload(client, "iris", "iris.arff");
    }

    private void upload(io.javalin.testtools.HttpClient client, String name, String resource)
            throws java.io.IOException {
        byte[] bytes;
        try (InputStream in = getClass().getResourceAsStream("/" + resource)) {
            bytes = in.readAllBytes();
        }
        MultipartBody body = new MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("name", name)
                .addFormDataPart("file", resource,
                        RequestBody.create(bytes, MediaType.parse("text/plain")))
                .build();
        Request req = new Request.Builder().url(client.getOrigin() + "/datasets").post(body).build();
        try (Response r = client.getOkHttp().newCall(req).execute()) {
            assertEquals(201, r.code(), r.body().string());
        }
    }
}
