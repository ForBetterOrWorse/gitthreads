// The REST half of the GitHub API watch. It compares what the app relies on (`rest.operations` in
// .github/api-watch.json) with GitHub's published endpoint descriptions: the newest version in `config.json`, or the
// version the app sends when that is the newest. `rest.snapshot` holds the facts recorded last time.
//
// Field paths in `rest.operations[].fields` are dotted property names of the response body. An array is transparent:
// the next name is looked up in the array's items, so `subject.type` is the same path for a notification list and for
// one notification, and `workflow_runs.pull_requests.head.ref` reaches into the runs array and then its pull requests.
import { isDeepStrictEqual } from 'node:util';
import { SourceError, readSource } from './api-watch-source.mjs';

const DOCS_BASE_URL = 'https://raw.githubusercontent.com/github/docs/main/';
export const CONFIG_URL = `${DOCS_BASE_URL}src/rest/lib/config.json`;
const VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const API_VERSION_LINE = /^pub const API_VERSION: &str = "(\d{4}-\d{2}-\d{2})";$/m;

/**
 * @typedef {{ verb: string, path: string, category: string, parameters: string[], fields: string[] }} Operation
 * @typedef {{ in: string, required: boolean, type: string[] }} ParameterFacts
 * @typedef {{ userToServerRest: boolean, serverToServer: boolean, fineGrainedPat: boolean, permissions: string[] }} ProgAccess
 * @typedef {{ exists: false } | { exists: true, parameters: Record<string, ParameterFacts | null>, statusCodes: string[], progAccess: ProgAccess, fields: Record<string, string[] | null> }} Facts
 * @typedef {{ operations: Operation[], snapshot: Record<string, Facts> }} RestWatch
 * @typedef {{ status: 'unchanged', version: string }
 *   | { status: 'changed', version: string, newVersion: string | null, differences: string[], snapshot: Record<string, Facts> }
 *   | { status: 'unreadable', url: string, error: string }} RestResult
 */

const isString = (value) => typeof value === 'string';
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value) => Array.isArray(value) && value.every(isString);

/** @param {Operation} operation */
export const operationKey = (operation) => `${operation.verb} ${operation.path}`;

/**
 * The version the app sends, from the line of `mod.rs` that defines it. Throws when the line is missing or reshaped.
 * @param {string} modRs
 */
export function readApiVersion(modRs) {
  const match = API_VERSION_LINE.exec(modRs);
  if (!match) {
    throw new Error('src-tauri/src/github/mod.rs has no line `pub const API_VERSION: &str = "YYYY-MM-DD";`.');
  }
  return match[1];
}

/**
 * `mod.rs` with the version line rewritten and every other line untouched.
 * @param {string} modRs
 * @param {string} version
 */
export function writeApiVersion(modRs, version) {
  readApiVersion(modRs);
  return modRs.replace(API_VERSION_LINE, `pub const API_VERSION: &str = "${version}";`);
}

/**
 * Throws when the watch file's `rest` object is hand-edited into a shape the check cannot read.
 * @param {unknown} rest
 * @returns {asserts rest is RestWatch}
 */
export function assertRestWatchShape(rest) {
  if (!Array.isArray(rest?.operations)) {
    throw new Error('Watch file has no "rest.operations" array.');
  }
  for (const operation of rest.operations) {
    for (const field of ['verb', 'path', 'category']) {
      if (!isString(operation?.[field])) {
        throw new Error(`Watch file has a "rest.operations" entry without a string "${field}".`);
      }
    }
    for (const field of ['parameters', 'fields']) {
      if (!isStringArray(operation[field])) {
        throw new Error(`Watch file operation ${operationKey(operation)} has no "${field}" string array.`);
      }
    }
  }
  if (!isObject(rest.snapshot)) {
    throw new Error('Watch file has no "rest.snapshot" object.');
  }
}

/**
 * Throws unless `config.json` lists the supported REST versions of github.com as dates, which is how a moved or
 * reshaped file shows up.
 * @param {unknown} config
 */
export function assertConfigShape(config) {
  const versions = config?.['api-versions']?.fpt;
  if (!Array.isArray(versions) || versions.length === 0 || !versions.every((version) => isString(version) && VERSION_PATTERN.test(version))) {
    throw new Error('Config JSON has no non-empty "api-versions"."fpt" array of YYYY-MM-DD versions.');
  }
}

/**
 * Throws unless a category file maps subcategories to arrays of operations with the fields the check reads.
 * @param {unknown} category
 */
export function assertCategoryShape(category) {
  if (!isObject(category)) {
    throw new Error('Category JSON is not an object.');
  }
  for (const [subcategory, operations] of Object.entries(category)) {
    if (!Array.isArray(operations)) {
      throw new Error(`Category subcategory "${subcategory}" is not an array.`);
    }
    for (const operation of operations) {
      if (!isString(operation?.verb) || !isString(operation.requestPath)) {
        throw new Error(`Category subcategory "${subcategory}" has an operation without a string "verb" and "requestPath".`);
      }
      const name = `${operation.verb} ${operation.requestPath}`;
      if (!Array.isArray(operation.parameters) || !operation.parameters.every((parameter) => isString(parameter?.name) && isString(parameter.in))) {
        throw new Error(`Operation ${name} has no "parameters" array of named parameters with an "in".`);
      }
      if (!Array.isArray(operation.statusCodes) || !operation.statusCodes.every((status) => isString(status?.httpStatusCode))) {
        throw new Error(`Operation ${name} has no "statusCodes" array of entries with a string "httpStatusCode".`);
      }
      if (operation.progAccess != null && !isObject(operation.progAccess)) {
        throw new Error(`Operation ${name} has a "progAccess" that is not an object.`);
      }
      if (!Array.isArray(operation.codeExamples) || !operation.codeExamples.every((example) => isString(example?.response?.statusCode))) {
        throw new Error(`Operation ${name} has no "codeExamples" array of entries with a "response.statusCode".`);
      }
    }
  }
}

/**
 * A schema with the branches of its `oneOf`, `anyOf`, and `allOf` spread out beside it.
 * @param {any} schema
 * @returns {any[]}
 */
function withBranches(schema) {
  if (!isObject(schema)) {
    return [];
  }
  const branches = [schema.oneOf, schema.anyOf, schema.allOf].filter(Array.isArray).flat();
  return [schema, ...branches.flatMap(withBranches)];
}

/**
 * The schemas to look a property up in: the given ones, their branches, and the items of every array among them.
 * @param {any[]} schemas
 * @returns {any[]}
 */
function lookupSchemas(schemas) {
  return schemas.flatMap(withBranches).flatMap((schema) => (schema.items ? [schema, ...lookupSchemas([schema.items])] : [schema]));
}

/**
 * The sorted JSON Schema type names a schema can have, `["unknown"]` when it names none.
 * @param {any[]} schemas
 * @returns {string[]}
 */
function typesOf(schemas) {
  const types = new Set();
  for (const schema of schemas.flatMap(withBranches)) {
    for (const type of [schema.type ?? (schema.properties ? 'object' : [])].flat()) {
      types.add(type);
    }
  }
  return types.size > 0 ? [...types].sort() : ['unknown'];
}

/**
 * The types of the response property at a dotted path, or null when no response schema has it.
 * @param {any[]} responseSchemas
 * @param {string} path
 * @returns {string[] | null}
 */
function fieldTypes(responseSchemas, path) {
  let current = responseSchemas;
  for (const name of path.split('.')) {
    current = lookupSchemas(current).flatMap((schema) => (isObject(schema.properties) && Object.hasOwn(schema.properties, name) ? [schema.properties[name]] : []));
    if (current.length === 0) {
      return null;
    }
  }
  return typesOf(current);
}

/**
 * What the app relies on for one operation, as the description records it.
 * @param {any} description The operation from a category file.
 * @param {Operation} operation
 * @returns {Facts}
 */
function describeOperation(description, operation) {
  const responseSchemas = description.codeExamples.filter((example) => example.response.statusCode.startsWith('2') && example.response.schema).map((example) => example.response.schema);
  const parameters = {};
  for (const name of operation.parameters) {
    const parameter = description.parameters.find((candidate) => candidate.name === name);
    parameters[name] = parameter ? { in: parameter.in, required: parameter.required === true, type: typesOf([parameter.schema]) } : null;
  }
  const fields = {};
  for (const path of operation.fields) {
    fields[path] = fieldTypes(responseSchemas, path);
  }
  const access = description.progAccess ?? {};
  return {
    exists: true,
    parameters,
    statusCodes: description.statusCodes.map((status) => status.httpStatusCode).sort(),
    progAccess: {
      userToServerRest: access.userToServerRest === true,
      serverToServer: access.serverToServer === true,
      fineGrainedPat: access.fineGrainedPat === true,
      permissions: (access.permissions ?? []).flatMap((permission) => Object.entries(permission).map(([name, level]) => `${name}: ${level}`)).sort(),
    },
    fields,
  };
}

/**
 * The facts for every watched operation, from the category files read for one version.
 * @param {Operation[]} operations
 * @param {Map<string, Record<string, any[]>>} categories Category file contents by category name.
 * @returns {Record<string, Facts>}
 */
export function buildSnapshot(operations, categories) {
  /** @type {Record<string, Facts>} */
  const snapshot = {};
  for (const operation of operations) {
    const descriptions = Object.values(categories.get(operation.category) ?? {}).flat();
    const description = descriptions.find((candidate) => candidate.verb === operation.verb && candidate.requestPath === operation.path);
    snapshot[operationKey(operation)] = description ? describeOperation(description, operation) : { exists: false };
  }
  return snapshot;
}

const showParameter = (parameter) => (parameter ? `${parameter.in} ${parameter.required ? 'required' : 'optional'} ${parameter.type.join('|')}` : 'missing');
const showTypes = (types) => (types ? types.join('|') : 'missing');

/**
 * Every difference between the recorded facts of one operation and the current ones.
 * @param {string} key
 * @param {Facts | undefined} recorded
 * @param {Facts} current
 * @returns {string[]}
 */
function compareFacts(key, recorded, current) {
  if (!recorded) {
    return [`${key}: not in the snapshot yet.`];
  }
  if (!recorded.exists || !current.exists) {
    if (recorded.exists === current.exists) {
      return [];
    }
    return [current.exists ? `${key}: operation exists again.` : `${key}: operation removed.`];
  }
  const differences = [];
  for (const [name, parameter] of Object.entries(current.parameters)) {
    if (!isDeepStrictEqual(recorded.parameters[name], parameter)) {
      differences.push(`${key}: parameter ${name} changed from ${showParameter(recorded.parameters[name])} to ${showParameter(parameter)}.`);
    }
  }
  if (!isDeepStrictEqual(recorded.statusCodes, current.statusCodes)) {
    differences.push(`${key}: status codes changed from ${recorded.statusCodes.join(', ')} to ${current.statusCodes.join(', ')}.`);
  }
  for (const [name, value] of Object.entries(current.progAccess)) {
    if (!isDeepStrictEqual(recorded.progAccess[name], value)) {
      differences.push(`${key}: progAccess ${name} changed from ${JSON.stringify(recorded.progAccess[name])} to ${JSON.stringify(value)}.`);
    }
  }
  for (const [path, types] of Object.entries(current.fields)) {
    if (!isDeepStrictEqual(recorded.fields[path], types)) {
      differences.push(`${key}: field ${path} ${types ? `changed from ${showTypes(recorded.fields[path])} to ${showTypes(types)}` : 'removed'}.`);
    }
  }
  return differences;
}

/**
 * Every difference between the recorded snapshot and the current one, for the watched operations.
 * @param {Operation[]} operations
 * @param {Record<string, Facts>} recorded
 * @param {Record<string, Facts>} current
 * @returns {string[]}
 */
export function compareSnapshots(operations, recorded, current) {
  return operations.flatMap((operation) => {
    const key = operationKey(operation);
    return compareFacts(key, recorded[key], current[key]);
  });
}

/**
 * The newest version of the REST API that github.com supports, from the version list.
 * @param {string[]} versions
 */
const newestVersion = (versions) => [...versions].sort().at(-1);

/**
 * @param {string} apiVersion The version the app sends.
 * @param {RestWatch} watch
 * @returns {Promise<RestResult>}
 */
export async function checkRest(apiVersion, watch) {
  try {
    const config = await readSource(CONFIG_URL, assertConfigShape);
    const newest = newestVersion(config['api-versions'].fpt);
    const newVersion = newest > apiVersion ? newest : null;
    const descriptionVersion = newVersion ?? apiVersion;

    const categories = new Map();
    for (const name of new Set(watch.operations.map((operation) => operation.category))) {
      categories.set(name, await readSource(`${DOCS_BASE_URL}src/rest/data/fpt-${descriptionVersion}/${name}.json`, assertCategoryShape));
    }
    const snapshot = buildSnapshot(watch.operations, categories);
    const differences = compareSnapshots(watch.operations, watch.snapshot, snapshot);
    if (!newVersion && differences.length === 0) {
      return { status: 'unchanged', version: apiVersion };
    }
    return { status: 'changed', version: apiVersion, newVersion, differences, snapshot };
  } catch (error) {
    if (error instanceof SourceError) {
      return { status: 'unreadable', url: error.url, error: error.message };
    }
    throw error;
  }
}

/**
 * The report section for the REST check.
 * @param {RestResult} result
 */
export function formatRest(result) {
  if (result.status === 'unreadable') {
    return `⚠️ Source unreadable: ${result.url}\n${result.error}\nUpdate the source path or shape check in scripts/api-watch-rest.mjs.`;
  }
  if (result.status === 'unchanged') {
    return `No change. Version ${result.version}, newest supported.`;
  }
  const lines = result.differences.map((difference) => `- ${difference}`);
  if (result.newVersion) {
    lines.unshift(`- New version ${result.newVersion}. The app sends ${result.version}.`);
  }
  return lines.join('\n');
}
