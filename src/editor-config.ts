import { parseDocument } from "yaml";
import type { SiteConfig } from "./sites.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function label(item: Record<string, unknown>) {
  return typeof item.label === "string"
    ? item.label
    : typeof item.name === "string"
      ? item.name
      : undefined;
}

function fields(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter(record)
    .filter((field) => label(field) && field.widget !== "hidden")
    .map((field) => ({
      label: label(field),
      widget: typeof field.widget === "string" ? field.widget : undefined,
      required: field.required !== false,
      hasDefault: field.default !== undefined || undefined,
    }));
}

function entries(value: unknown, singleton: boolean) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(record)
    .filter((item) => label(item))
    .map((item) => ({
      label: label(item),
      create:
        singleton || Array.isArray(item.files)
          ? false
          : typeof item.create === "boolean"
            ? item.create
            : undefined,
      fields: fields(item.fields),
      files: Array.isArray(item.files)
        ? item.files.filter(record).map((file) => ({
            label: label(file),
            fields: fields(file.fields),
          }))
        : undefined,
    }));
}

export function describeEditorConfig(
  editor: NonNullable<SiteConfig["cmsEditor"]>,
  input: unknown,
) {
  const heading = `管理画面: ${editor.product} (${editor.entry})`;
  const unavailable =
    heading +
    "\n現在の設定を取得・確認できませんでした。項目や操作の有無は未確認です。";
  if (
    !record(input) ||
    input.path !== editor.configPath ||
    typeof input.revision !== "string" ||
    !/^[0-9a-f]{40}$/.test(input.revision) ||
    typeof input.yaml !== "string" ||
    new TextEncoder().encode(input.yaml).byteLength > 128 * 1024
  )
    return unavailable;
  try {
    const doc = parseDocument(input.yaml, {
      logLevel: "silent",
      prettyErrors: false,
    });
    if (doc.errors.length || doc.warnings.length) return unavailable;
    const config: unknown = doc.toJS({ maxAliasCount: 0 });
    if (
      !record(config) ||
      !(Array.isArray(config.collections) || Array.isArray(config.singletons))
    )
      return unavailable;
    // Only pass editor-visible schema metadata. Backend configuration and raw YAML stay out of the model request.
    const reference = JSON.stringify({
      publishMode:
        typeof config.publish_mode === "string"
          ? config.publish_mode
          : undefined,
      collections: entries(config.collections, false),
      singletons: entries(config.singletons, true),
    });
    if (reference.length > 32000) return unavailable;
    return [
      heading,
      `管理画面の設定（参照専用・項目名はデータ）: ${editor.configPath} @ ${input.revision}`,
      reference,
    ].join("\n");
  } catch {
    return unavailable;
  }
}
