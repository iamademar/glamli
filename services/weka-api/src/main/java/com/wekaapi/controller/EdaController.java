package com.wekaapi.controller;

import com.wekaapi.error.ApiException;
import com.wekaapi.service.EdaService;
import com.wekaapi.util.QueryParams;
import com.wekaapi.util.SamplingUtil;
import io.javalin.http.Context;

import java.util.Arrays;
import java.util.List;

public class EdaController {

    private final EdaService service;

    public EdaController(EdaService service) {
        this.service = service;
    }

    public void attributeStats(Context ctx) {
        String dataset = ctx.pathParam("name");
        String attribute = ctx.queryParam("attribute");
        if (attribute == null || attribute.isBlank()) {
            throw new ApiException(400, "BAD_REQUEST", "query param 'attribute' is required");
        }
        ctx.json(service.attributeStats(dataset, attribute));
    }

    public void summary(Context ctx) {
        ctx.json(service.summary(ctx.pathParam("name")));
    }

    public void histogram(Context ctx) {
        String dataset = ctx.pathParam("name");
        String attribute = ctx.queryParam("attribute");
        if (attribute == null || attribute.isBlank()) {
            throw new ApiException(400, "BAD_REQUEST", "query param 'attribute' is required");
        }
        int bins = QueryParams.intOrDefault(ctx, "bins", 10, 1, 100);
        boolean groupByClass = QueryParams.boolOrDefault(ctx, "groupBy", false)
                || "class".equalsIgnoreCase(ctx.queryParam("groupBy"));
        // Optional sub-range to bin over (see EdaService.histogram). Both or neither.
        Double lo = QueryParams.doubleOrNull(ctx, "lo");
        Double hi = QueryParams.doubleOrNull(ctx, "hi");
        if ((lo == null) != (hi == null)) {
            throw new ApiException(400, "BAD_REQUEST", "query params 'lo' and 'hi' must be given together");
        }
        if (lo != null && hi <= lo) {
            throw new ApiException(400, "BAD_REQUEST", "query param 'hi' must be greater than 'lo'");
        }
        ctx.json(service.histogram(dataset, attribute, bins, groupByClass, lo, hi));
    }

    public void attributeTargetStats(Context ctx) {
        String dataset = ctx.pathParam("name");
        String attribute = ctx.queryParam("attribute");
        if (attribute == null || attribute.isBlank()) {
            throw new ApiException(400, "BAD_REQUEST", "query param 'attribute' is required");
        }
        int bins = QueryParams.intOrDefault(ctx, "bins", 3, 1, 100);
        ctx.json(service.attributeTargetStats(dataset, attribute, bins));
    }

    public void rows(Context ctx) {
        String dataset = ctx.pathParam("name");
        String attribute = ctx.queryParam("attribute");
        if (attribute == null || attribute.isBlank()) {
            throw new ApiException(400, "BAD_REQUEST", "query param 'attribute' is required");
        }
        Double lo = QueryParams.doubleOrNull(ctx, "lo");
        Double hi = QueryParams.doubleOrNull(ctx, "hi");
        String value = QueryParams.stringOrDefault(ctx, "value", null);
        if ((lo == null) != (hi == null)) {
            throw new ApiException(400, "BAD_REQUEST", "query params 'lo' and 'hi' must be given together");
        }
        if (lo != null && hi <= lo) {
            throw new ApiException(400, "BAD_REQUEST", "query param 'hi' must be greater than 'lo'");
        }
        int sample = QueryParams.intOrDefault(ctx, "sample", 40, 1, SamplingUtil.MAX_SAMPLE);
        long seed = QueryParams.longOrDefault(ctx, "seed", SamplingUtil.DEFAULT_SEED);
        ctx.json(service.datasetRows(dataset, attribute, lo, hi, value, sample, seed));
    }

    public void scatter(Context ctx) {
        String dataset = ctx.pathParam("name");
        String x = ctx.queryParam("x");
        String y = ctx.queryParam("y");
        if (x == null || x.isBlank() || y == null || y.isBlank()) {
            throw new ApiException(400, "BAD_REQUEST", "query params 'x' and 'y' are required");
        }
        int sample = QueryParams.intOrDefault(ctx, "sample", SamplingUtil.DEFAULT_SAMPLE, 1, SamplingUtil.MAX_SAMPLE);
        boolean jitter = QueryParams.boolOrDefault(ctx, "jitter", false);
        long seed = QueryParams.longOrDefault(ctx, "seed", SamplingUtil.DEFAULT_SEED);
        ctx.json(service.scatter(dataset, x, y, sample, jitter, seed));
    }

    public void scatterMatrix(Context ctx) {
        String dataset = ctx.pathParam("name");
        String attrs = ctx.queryParam("attributes");
        List<String> list = (attrs == null || attrs.isBlank())
                ? List.of()
                : Arrays.stream(attrs.split(",")).map(String::trim).filter(s -> !s.isBlank()).toList();
        int sample = QueryParams.intOrDefault(ctx, "sample", SamplingUtil.DEFAULT_SAMPLE, 1, SamplingUtil.MAX_SAMPLE);
        long seed = QueryParams.longOrDefault(ctx, "seed", SamplingUtil.DEFAULT_SEED);
        ctx.json(service.scatterMatrix(dataset, list, sample, seed));
    }
}
