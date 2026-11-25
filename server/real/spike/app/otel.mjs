// Spike only: the instrumentation shape shop-api will have (HTTP + pg + runtime metrics, 1% head sampling, OTLP to the in-cluster agent).
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';

if (process.env.OTEL === '1') {
  const base = process.env.OTEL_ENDPOINT;
  new NodeSDK({
    serviceName: 'shop-api',
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(0.01) }),
    traceExporter: new OTLPTraceExporter({ url: `${base}/v1/traces` }),
    metricReader: new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics` }), exportIntervalMillis: 10000 }),
    instrumentations: [new HttpInstrumentation(), new PgInstrumentation(), new RuntimeNodeInstrumentation()],
  }).start();
}
