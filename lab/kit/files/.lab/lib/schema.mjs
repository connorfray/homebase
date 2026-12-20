// A small JSON Schema validator for the lab's own files (PROTOCOL.md section 6).
// It supports only the keywords the kit's schemas use. A schema with any other keyword
// throws, so a rule this validator cannot check is never silently skipped.

const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description']);
const KEYWORDS = new Set([
  '$ref',
  'type',
  'enum',
  'const',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'anyOf',
]);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function hasType(value, type) {
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeOf(value) === type;
}

function resolveRef(root, ref) {
  const m = /^#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(ref);
  const target = m && isPlainObject(root.$defs) ? root.$defs[m[1]] : undefined;
  if (target === undefined) throw new Error(`schema: cannot resolve $ref ${ref}`);
  return target;
}

function check(root, schema, value, path, errors) {
  if (!isPlainObject(schema)) throw new Error(`schema at ${path || '/'} is not an object`);
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key) && !ANNOTATIONS.has(key)) {
      throw new Error(`schema: unsupported keyword "${key}"`);
    }
  }
  const fail = (message) => errors.push({ path: path || '/', message });

  if (schema.$ref !== undefined) check(root, resolveRef(root, schema.$ref), value, path, errors);

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    for (const type of types) {
      if (!TYPES.has(type)) throw new Error(`schema: unknown type "${type}"`);
    }
    if (!types.some((type) => hasType(value, type))) {
      fail(`expected ${types.join(' or ')}, got ${typeOf(value)}`);
      return;
    }
  }
  if (schema.enum !== undefined && !schema.enum.some((option) => option === value)) {
    fail(`expected one of ${JSON.stringify(schema.enum)}`);
  }
  if (schema.const !== undefined && schema.const !== value) {
    fail(`expected ${JSON.stringify(schema.const)}`);
  }
  if (schema.anyOf !== undefined) {
    const passes = schema.anyOf.some((option) => {
      const inner = [];
      check(root, option, value, path, inner);
      return inner.length === 0;
    });
    if (!passes) fail('matches none of the allowed forms');
  }

  if (typeof value === 'string') {
    // Length in code points, as JSON Schema defines it.
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) {
      fail(`shorter than ${schema.minLength} characters`);
    }
    if (schema.maxLength !== undefined && length > schema.maxLength) {
      fail(`longer than ${schema.maxLength} characters`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
      fail(`does not match ${schema.pattern}`);
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) fail(`below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      fail(`fewer than ${schema.minItems} items`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      fail(`more than ${schema.maxItems} items`);
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => check(root, schema.items, item, `${path}/${i}`, errors));
    }
  }
  if (isPlainObject(value)) {
    const properties = schema.properties ?? {};
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) fail(`missing key "${name}"`);
    }
    for (const [name, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, name)) {
        check(root, properties[name], item, `${path}/${name}`, errors);
      } else if (schema.additionalProperties === false) {
        fail(`unknown key "${name}"`);
      } else if (isPlainObject(schema.additionalProperties)) {
        check(root, schema.additionalProperties, item, `${path}/${name}`, errors);
      }
    }
  }
}

// Returns a list of {path, message}; empty when the value fits the schema.
export function validate(schema, value) {
  const errors = [];
  check(schema, schema, value, '', errors);
  return errors;
}

// Throws with every problem listed when the value does not fit the schema.
export function assertValid(schema, value, name = 'value') {
  const errors = validate(schema, value);
  if (errors.length > 0) {
    const list = errors.map((e) => `  ${e.path}: ${e.message}`).join('\n');
    throw new Error(`${name} does not fit its schema:\n${list}`);
  }
  return value;
}

// Lists every place in a schema where an object could accept unknown keys.
// The kit's schemas must return an empty list, so unknown keys fail closed.
export function openObjects(schema) {
  const found = [];
  const walk = (node, path) => {
    if (!isPlainObject(node)) return;
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (types.includes('object') && node.additionalProperties === undefined) {
      found.push(path || '/');
    }
    for (const [name, child] of Object.entries(node.properties ?? {})) {
      walk(child, `${path}/properties/${name}`);
    }
    for (const [name, child] of Object.entries(node.$defs ?? {})) {
      walk(child, `${path}/$defs/${name}`);
    }
    if (isPlainObject(node.additionalProperties)) {
      walk(node.additionalProperties, `${path}/additionalProperties`);
    }
    walk(node.items, `${path}/items`);
    (node.anyOf ?? []).forEach((child, i) => walk(child, `${path}/anyOf/${i}`));
  };
  walk(schema, '');
  return found;
}
