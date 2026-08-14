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

public class EvaluateIT {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir Path modelsDir;
    @TempDir Path dataDir;

    @Test
    public void evaluate_on_training_set_is_accurate() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            byte[] iris;
            try (InputStream in = getClass().getResourceAsStream("/iris.arff")) {
                iris = in.readAllBytes();
            }

            MultipartBody body = new MultipartBody.Builder()
                    .setType(MultipartBody.FORM)
                    .addFormDataPart("name", "iris")
                    .addFormDataPart("file", "iris.arff",
                            RequestBody.create(iris, MediaType.parse("text/plain")))
                    .build();
            Request upload = new Request.Builder()
                    .url(client.getOrigin() + "/datasets")
                    .post(body)
                    .build();
            try (Response r = client.getOkHttp().newCall(upload).execute()) {
                assertEquals(201, r.code(), r.body().string());
            }

            String trainJson = "{\"dataset\":\"iris\",\"algorithm\":\"weka.classifiers.trees.J48\",\"modelName\":\"iris-j48\"}";
            Request train = new Request.Builder()
                    .url(client.getOrigin() + "/train")
                    .post(RequestBody.create(trainJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(train).execute()) {
                assertEquals(201, r.code(), r.body().string());
            }

            String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\"}";
            Request eval = new Request.Builder()
                    .url(client.getOrigin() + "/evaluate")
                    .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(eval).execute()) {
                String text = r.body().string();
                assertEquals(200, r.code(), text);
                JsonNode body2 = MAPPER.readTree(text);
                double accuracy = body2.get("accuracy").asDouble();
                assertTrue(accuracy > 0.9, "expected accuracy > 0.9, got " + accuracy);
                assertEquals(150, body2.get("numInstances").asInt());
                assertEquals("test_set", body2.get("method").asText());
            }
        });
    }

    @Test
    public void evaluate_cross_validation_uses_all_instances() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"cross_validation\",\"folds\":10}";
            Request eval = new Request.Builder()
                    .url(client.getOrigin() + "/evaluate")
                    .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(eval).execute()) {
                String text = r.body().string();
                assertEquals(200, r.code(), text);
                JsonNode body = MAPPER.readTree(text);
                assertEquals("cross_validation", body.get("method").asText());
                assertEquals(10, body.get("folds").asInt());
                assertEquals(150, body.get("numInstances").asInt());
                assertTrue(body.get("accuracy").asDouble() > 0.8,
                        "expected CV accuracy > 0.8, got " + body.get("accuracy").asDouble());
            }
        });
    }

    @Test
    public void evaluate_cross_validation_per_fold_returns_fold_stats() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"cross_validation\",\"folds\":10,\"perFold\":true}";
            JsonNode first = null;
            for (int attempt = 0; attempt < 2; attempt++) {
                Request eval = new Request.Builder()
                        .url(client.getOrigin() + "/evaluate")
                        .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                        .build();
                try (Response r = client.getOkHttp().newCall(eval).execute()) {
                    String text = r.body().string();
                    assertEquals(200, r.code(), text);
                    JsonNode body = MAPPER.readTree(text);
                    JsonNode fs = body.get("foldStats");
                    assertNotNull(fs, "expected foldStats in per-fold response");
                    assertEquals("accuracy", fs.get("metric").asText());
                    assertEquals(10, fs.get("folds").asInt());
                    assertEquals(10, fs.get("scores").size(), "one score per fold");
                    // mean of the per-fold scores tracks the aggregate CV accuracy closely.
                    double aggregate = body.get("accuracy").asDouble();
                    double foldMean = fs.get("mean").asDouble();
                    assertEquals(aggregate, foldMean, 0.05,
                            "per-fold mean should be near the aggregate CV accuracy");
                    assertTrue(fs.get("min").asDouble() <= fs.get("mean").asDouble());
                    assertTrue(fs.get("max").asDouble() >= fs.get("mean").asDouble());
                    if (attempt == 0) {
                        first = fs;
                    } else {
                        // Same seed + folds -> byte-for-byte identical fold scores (reproducible).
                        assertEquals(first.get("scores").toString(), fs.get("scores").toString(),
                                "per-fold scores must be reproducible for the same seed");
                    }
                }
            }
        });
    }

    @Test
    public void evaluate_per_fold_reports_train_vs_cv_gap() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"cross_validation\",\"folds\":10,\"perFold\":true}";
            Request eval = new Request.Builder()
                    .url(client.getOrigin() + "/evaluate")
                    .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(eval).execute()) {
                String text = r.body().string();
                assertEquals(200, r.code(), text);
                JsonNode fs = MAPPER.readTree(text).get("foldStats");
                assertNotNull(fs.get("trainMean"), "expected trainMean in foldStats");
                assertNotNull(fs.get("gap"), "expected gap in foldStats");
                // A classifier scores at least as well on the rows it trained on as on held-out
                // ones, so for an accuracy metric the gap is >= 0 (bar rounding).
                double trainMean = fs.get("trainMean").asDouble();
                double mean = fs.get("mean").asDouble();
                assertTrue(trainMean >= mean - 1e-9,
                        "resubstitution accuracy should be >= CV accuracy; got train " + trainMean
                                + " vs cv " + mean);
                // gap is derived from the unrounded means and then rounded, so comparing it to
                // the difference of the two already-rounded values allows one rounding step.
                assertEquals(trainMean - mean, fs.get("gap").asDouble(), 1e-3,
                        "gap should be trainMean - mean for an accuracy metric");
            }
        });
    }

    @Test
    public void evaluate_per_fold_does_not_change_the_aggregate_metrics() {
        // The winning model is selected on these aggregate numbers, so asking for the per-fold
        // spread must not perturb them. Guards the shared fold loop: a fresh Random per fold or a
        // missing setPriors would shift these silently, and the 0.05 tolerance in the fold-stats
        // test above is far too loose to catch it.
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            String[] bodies = new String[2];
            boolean[] perFold = {false, true};
            for (int i = 0; i < 2; i++) {
                String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"cross_validation\""
                        + ",\"folds\":10,\"seed\":42,\"perFold\":" + perFold[i] + "}";
                Request eval = new Request.Builder()
                        .url(client.getOrigin() + "/evaluate")
                        .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                        .build();
                try (Response r = client.getOkHttp().newCall(eval).execute()) {
                    String text = r.body().string();
                    assertEquals(200, r.code(), text);
                    com.fasterxml.jackson.databind.node.ObjectNode node =
                            (com.fasterxml.jackson.databind.node.ObjectNode) MAPPER.readTree(text);
                    node.remove("foldStats"); // the only intended difference
                    bodies[i] = node.toString();
                }
            }
            assertEquals(bodies[0], bodies[1],
                    "perFold must not change any aggregate metric (accuracy, kappa, confusion "
                            + "matrix, per-class); only add foldStats");
        });
    }

    @Test
    public void evaluate_percentage_split_holds_out_test_portion() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"percentage_split\",\"trainPercent\":66.0}";
            Request eval = new Request.Builder()
                    .url(client.getOrigin() + "/evaluate")
                    .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(eval).execute()) {
                String text = r.body().string();
                assertEquals(200, r.code(), text);
                JsonNode body = MAPPER.readTree(text);
                assertEquals("percentage_split", body.get("method").asText());
                // 150 * 66% = 99 train -> 51 test instances held out
                assertEquals(51, body.get("numInstances").asInt());
            }
        });
    }

    @Test
    public void evaluate_percentage_split_preserve_order_skips_shuffle() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            // iris.arff is sorted by class (50 setosa, 50 versicolor, 50 virginica). With
            // preserveOrder=true the held-out 34% (last 51 rows) is almost entirely the
            // final class, so a model trained on the first 99 (which never see much of
            // that class) scores far worse than a normal (shuffled/stratified) split.
            String evalJson =
                    "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"percentage_split\","
                            + "\"trainPercent\":66.0,\"preserveOrder\":true}";
            Request eval = new Request.Builder()
                    .url(client.getOrigin() + "/evaluate")
                    .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(eval).execute()) {
                String text = r.body().string();
                assertEquals(200, r.code(), text);
                JsonNode body = MAPPER.readTree(text);
                assertEquals("percentage_split", body.get("method").asText());
                assertTrue(body.get("preserveOrder").asBoolean());
                assertEquals(51, body.get("numInstances").asInt());
                assertTrue(body.get("accuracy").asDouble() < 0.5,
                        "expected order-preserved split accuracy < 0.5 (unseen class), got "
                                + body.get("accuracy").asDouble());
            }
        });
    }

    @Test
    public void evaluate_rejects_unknown_method() {
        JavalinTest.test(TestSupport.app(modelsDir, dataDir), (server, client) -> {
            uploadIrisAndTrainJ48(client);

            String evalJson = "{\"model\":\"iris-j48\",\"dataset\":\"iris\",\"method\":\"bogus\"}";
            Request eval = new Request.Builder()
                    .url(client.getOrigin() + "/evaluate")
                    .post(RequestBody.create(evalJson, MediaType.parse("application/json")))
                    .build();
            try (Response r = client.getOkHttp().newCall(eval).execute()) {
                String text = r.body().string();
                assertEquals(400, r.code(), text);
                assertEquals("INVALID_EVAL_METHOD", MAPPER.readTree(text).get("code").asText());
            }
        });
    }

    private void uploadIrisAndTrainJ48(io.javalin.testtools.HttpClient client) throws Exception {
        byte[] iris;
        try (InputStream in = getClass().getResourceAsStream("/iris.arff")) {
            iris = in.readAllBytes();
        }
        MultipartBody body = new MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("name", "iris")
                .addFormDataPart("file", "iris.arff",
                        RequestBody.create(iris, MediaType.parse("text/plain")))
                .build();
        Request upload = new Request.Builder()
                .url(client.getOrigin() + "/datasets")
                .post(body)
                .build();
        try (Response r = client.getOkHttp().newCall(upload).execute()) {
            assertEquals(201, r.code(), r.body().string());
        }
        String trainJson = "{\"dataset\":\"iris\",\"algorithm\":\"weka.classifiers.trees.J48\",\"modelName\":\"iris-j48\"}";
        Request train = new Request.Builder()
                .url(client.getOrigin() + "/train")
                .post(RequestBody.create(trainJson, MediaType.parse("application/json")))
                .build();
        try (Response r = client.getOkHttp().newCall(train).execute()) {
            assertEquals(201, r.code(), r.body().string());
        }
    }
}
