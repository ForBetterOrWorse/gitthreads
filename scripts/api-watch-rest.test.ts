import { assertCategoryShape, assertConfigShape, assertRestWatchShape, buildSnapshot, checkRest, compareSnapshots, readApiVersion, formatRest, writeApiVersion } from './api-watch-rest.mjs';

const CONFIG_URL = 'https://raw.githubusercontent.com/github/docs/main/src/rest/lib/config.json';
const categoryUrl = (version: string, category: string) => `https://raw.githubusercontent.com/github/docs/main/src/rest/data/fpt-${version}/${category}.json`;

const watched = { verb: 'get', path: '/notifications', category: 'activity', parameters: ['all', 'per_page'], fields: ['id', 'subject.type'] };

function description(overrides: Record<string, unknown> = {}) {
  return {
    verb: 'get',
    requestPath: '/notifications',
    parameters: [
      { name: 'all', in: 'query', required: false, schema: { type: 'boolean' } },
      { name: 'per_page', in: 'query', schema: { type: 'integer' } },
    ],
    statusCodes: [
      { httpStatusCode: '200', description: '<p>OK</p>' },
      { httpStatusCode: '304', description: '<p>Not modified</p>' },
    ],
    progAccess: { userToServerRest: false, serverToServer: false, fineGrainedPat: false, permissions: [] },
    codeExamples: [
      {
        response: {
          statusCode: '200',
          schema: {
            type: 'array',
            items: { type: 'object', properties: { id: { type: 'string' }, subject: { type: 'object', properties: { type: { type: 'string' } } } } },
          },
        },
      },
    ],
    ...overrides,
  };
}

const activity = (...operations: unknown[]) => ({ notifications: operations });
const snapshotOf = (...operations: unknown[]) => buildSnapshot([watched], new Map([['activity', activity(...operations)]]));
const differencesFor = (current: unknown) => compareSnapshots([watched], snapshotOf(description()), snapshotOf(current));

describe('readApiVersion', () => {
  it('should read the version from the constant line', () => {
    const modRs = 'const A: u8 = 1;\npub const API_VERSION: &str = "2026-03-10";\nconst USER_AGENT: &str = "GitThreads";\n';
    expect(readApiVersion(modRs)).toBe('2026-03-10');
  });

  it.each([
    ['a private constant', 'const API_VERSION: &str = "2026-03-10";\n'],
    ['a version that is not a date', 'pub const API_VERSION: &str = "latest";\n'],
    ['a constant split over two lines', 'pub const API_VERSION: &str =\n    "2026-03-10";\n'],
    ['no constant', 'const USER_AGENT: &str = "GitThreads";\n'],
  ])('should throw on %s', (_name, modRs) => {
    expect(() => readApiVersion(modRs)).toThrow('API_VERSION');
  });
});

describe('writeApiVersion', () => {
  it('should rewrite only the version line', () => {
    const modRs = 'const A: u8 = 1;\npub const API_VERSION: &str = "2026-03-10";\nconst B: &str = "2026-03-10";\n';
    expect(writeApiVersion(modRs, '2026-09-01')).toBe('const A: u8 = 1;\npub const API_VERSION: &str = "2026-09-01";\nconst B: &str = "2026-03-10";\n');
  });
});

describe('assertConfigShape', () => {
  it('should accept the supported versions of github.com', () => {
    expect(() => assertConfigShape({ 'api-versions': { fpt: ['2022-11-28', '2026-03-10'] } })).not.toThrow();
  });

  it.each([
    ['a missing api-versions key', {}],
    ['an fpt that is not an array', { 'api-versions': { fpt: '2026-03-10' } }],
    ['an empty fpt', { 'api-versions': { fpt: [] } }],
    ['a version that is not a date', { 'api-versions': { fpt: ['2026-03-10', 'next'] } }],
  ])('should reject %s', (_name, config) => {
    expect(() => assertConfigShape(config)).toThrow('"api-versions"."fpt"');
  });
});

describe('assertCategoryShape', () => {
  it('should accept an operation without progAccess', () => {
    const operation: Record<string, unknown> = description();
    delete operation.progAccess;
    expect(() => assertCategoryShape(activity(operation))).not.toThrow();
  });

  it.each([
    ['an array instead of an object', [description()], 'not an object'],
    ['a subcategory that is not an array', { notifications: description() }, 'not an array'],
    ['an operation without a requestPath', activity({ ...description(), requestPath: undefined }), 'requestPath'],
    ['parameters that are not an array', activity(description({ parameters: {} })), 'parameters'],
    ['a status code without httpStatusCode', activity(description({ statusCodes: [{ code: '200' }] })), 'statusCodes'],
    ['a progAccess that is a string', activity(description({ progAccess: 'none' })), 'progAccess'],
    ['code examples without a response status', activity(description({ codeExamples: [{ response: {} }] })), 'codeExamples'],
  ])('should reject %s', (_name, category, message) => {
    expect(() => assertCategoryShape(category)).toThrow(message);
  });
});

describe('assertRestWatchShape', () => {
  const rest = { operations: [watched], snapshot: {} };

  it('should accept a well-formed rest object', () => {
    expect(() => assertRestWatchShape(rest)).not.toThrow();
  });

  it.each([
    ['no operations', { ...rest, operations: undefined }, 'rest.operations'],
    ['an operation without a category', { ...rest, operations: [{ ...watched, category: undefined }] }, 'category'],
    ['an operation whose fields are not strings', { ...rest, operations: [{ ...watched, fields: [1] }] }, 'fields'],
    ['no snapshot', { ...rest, snapshot: [] }, 'rest.snapshot'],
  ])('should reject %s', (_name, value, message) => {
    expect(() => assertRestWatchShape(value)).toThrow(message);
  });
});

describe('buildSnapshot', () => {
  it('should record parameters, status codes, access, and field types of the description', () => {
    expect(snapshotOf(description())).toEqual({
      'get /notifications': {
        exists: true,
        parameters: { all: { in: 'query', required: false, type: ['boolean'] }, per_page: { in: 'query', required: false, type: ['integer'] } },
        statusCodes: ['200', '304'],
        progAccess: { userToServerRest: false, serverToServer: false, fineGrainedPat: false, permissions: [] },
        fields: { id: ['string'], 'subject.type': ['string'] },
      },
    });
  });

  it('should look a field up in the items of an array and inside a wrapper object', () => {
    const runs = { verb: 'get', path: '/runs', category: 'actions', parameters: [], fields: ['workflow_runs.id', 'workflow_runs.head.ref', 'total_count'] };
    const schema = {
      type: 'object',
      properties: {
        total_count: { type: 'integer' },
        workflow_runs: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, head: { type: ['object', 'null'], properties: { ref: { type: 'string' } } } } } },
      },
    };
    const run = description({ requestPath: '/runs', codeExamples: [{ response: { statusCode: '200', schema } }] });
    const snapshot = buildSnapshot([runs], new Map([['actions', { runs: [run] }]]));
    expect(snapshot['get /runs']).toMatchObject({ fields: { 'workflow_runs.id': ['integer'], 'workflow_runs.head.ref': ['string'], total_count: ['integer'] } });
  });

  it('should merge the branches of a oneOf and record null for a path no branch has', () => {
    const user = { verb: 'get', path: '/user', category: 'users', parameters: [], fields: ['login', 'plan.name', 'missing'] };
    const schema = {
      oneOf: [
        { type: 'object', properties: { login: { type: 'string' }, plan: { type: 'object', properties: { name: { type: 'string' } } } } },
        { type: 'object', properties: { login: { type: 'string' } } },
      ],
    };
    const description = { verb: 'get', requestPath: '/user', parameters: [], statusCodes: [], progAccess: {}, codeExamples: [{ response: { statusCode: '200', schema } }] };
    const snapshot = buildSnapshot([user], new Map([['users', { users: [description] }]]));
    expect(snapshot['get /user']).toMatchObject({ fields: { login: ['string'], 'plan.name': ['string'], missing: null } });
  });

  it('should read the type of a field that allows null from a type array', () => {
    const snapshot = snapshotOf(
      description({
        codeExamples: [{ response: { statusCode: '200', schema: { type: 'array', items: { type: 'object', properties: { id: { type: ['string', 'null'] } } } } } }],
      })
    );
    expect(snapshot['get /notifications']).toMatchObject({ fields: { id: ['null', 'string'], 'subject.type': null } });
  });

  it('should record a listed parameter the operation does not have as null', () => {
    const snapshot = snapshotOf(description({ parameters: [] }));
    expect(snapshot['get /notifications']).toMatchObject({ parameters: { all: null, per_page: null } });
  });

  it('should record an operation the category does not have as not existing', () => {
    expect(snapshotOf(description({ requestPath: '/moved' }))).toEqual({ 'get /notifications': { exists: false } });
  });
});

describe('compareSnapshots', () => {
  it('should report nothing when the description is unchanged', () => {
    expect(differencesFor(description())).toEqual([]);
  });

  it('should report a removed operation', () => {
    expect(differencesFor(description({ requestPath: '/moved' }))).toEqual(['get /notifications: operation removed.']);
  });

  it('should report an operation the snapshot has no entry for', () => {
    expect(compareSnapshots([watched], {}, snapshotOf(description()))).toEqual(['get /notifications: not in the snapshot yet.']);
  });

  it('should report a parameter that became required and one that was removed', () => {
    const current = description({ parameters: [{ name: 'all', in: 'query', required: true, schema: { type: 'boolean' } }] });
    expect(differencesFor(current)).toEqual(['get /notifications: parameter all changed from query optional boolean to query required boolean.', 'get /notifications: parameter per_page changed from query optional integer to missing.']);
  });

  it('should report a parameter that moved to another location or type', () => {
    const current = description({
      parameters: [
        { name: 'all', in: 'path', required: false, schema: { type: 'boolean' } },
        { name: 'per_page', in: 'query', schema: { type: 'string' } },
      ],
    });
    expect(differencesFor(current)).toEqual(['get /notifications: parameter all changed from query optional boolean to path optional boolean.', 'get /notifications: parameter per_page changed from query optional integer to query optional string.']);
  });

  it('should report a removed field', () => {
    const schema = { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } };
    expect(differencesFor(description({ codeExamples: [{ response: { statusCode: '200', schema } }] }))).toEqual(['get /notifications: field subject.type removed.']);
  });

  it('should report a retyped field', () => {
    const schema = {
      type: 'array',
      items: { type: 'object', properties: { id: { type: 'integer' }, subject: { type: 'object', properties: { type: { type: ['string', 'null'] } } } } },
    };
    expect(differencesFor(description({ codeExamples: [{ response: { statusCode: '200', schema } }] }))).toEqual([
      'get /notifications: field id changed from string to integer.',
      'get /notifications: field subject.type changed from string to null|string.',
    ]);
  });

  it('should report changed status codes', () => {
    const current = description({ statusCodes: [{ httpStatusCode: '200' }, { httpStatusCode: '410' }] });
    expect(differencesFor(current)).toEqual(['get /notifications: status codes changed from 200, 304 to 200, 410.']);
  });

  it('should report changed progAccess', () => {
    const current = description({ progAccess: { userToServerRest: false, serverToServer: false, fineGrainedPat: true, permissions: [{ Notifications: 'read' }] } });
    expect(differencesFor(current)).toEqual(['get /notifications: progAccess fineGrainedPat changed from false to true.', 'get /notifications: progAccess permissions changed from [] to ["Notifications: read"].']);
  });

  it('should ignore the description text and the order of the status codes', () => {
    const current = description({
      statusCodes: [
        { httpStatusCode: '304', description: '<p>Changed</p>' },
        { httpStatusCode: '200', description: '<p>Fine</p>' },
      ],
      title: 'New title',
    });
    expect(differencesFor(current)).toEqual([]);
  });
});

describe('checkRest', () => {
  const recorded = snapshotOf(description());
  const watch = { operations: [watched], snapshot: recorded };

  function serve(routes: Record<string, unknown>) {
    const fetchMock = vi.fn(async (url: string) => {
      if (!(url in routes)) {
        return new Response('missing', { status: 404 });
      }
      return new Response(JSON.stringify(routes[url]), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should be unchanged when the newest version is the app version and the snapshot matches', async () => {
    serve({ [CONFIG_URL]: { 'api-versions': { fpt: ['2022-11-28', '2026-03-10'] } }, [categoryUrl('2026-03-10', 'activity')]: activity(description()) });
    expect(await checkRest('2026-03-10', watch)).toEqual({ status: 'unchanged', version: '2026-03-10' });
  });

  it('should fetch each category once however many operations use it', async () => {
    const second = { ...watched, verb: 'put', path: '/notifications' };
    const fetchMock = serve({
      [CONFIG_URL]: { 'api-versions': { fpt: ['2026-03-10'] } },
      [categoryUrl('2026-03-10', 'activity')]: activity(description(), description({ verb: 'put' })),
    });
    await checkRest('2026-03-10', { operations: [watched, second], snapshot: {} });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([CONFIG_URL, categoryUrl('2026-03-10', 'activity')]);
  });

  it('should report a newer version as changed and compare the snapshot with that version', async () => {
    const retyped = { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, subject: { type: 'object', properties: { type: { type: 'string' } } } } } };
    serve({
      [CONFIG_URL]: { 'api-versions': { fpt: ['2022-11-28', '2026-03-10', '2026-09-01'] } },
      [categoryUrl('2026-03-10', 'activity')]: activity(description()),
      [categoryUrl('2026-09-01', 'activity')]: activity(description({ codeExamples: [{ response: { statusCode: '200', schema: retyped } }] })),
    });
    const result = await checkRest('2026-03-10', watch);
    expect(result).toMatchObject({ status: 'changed', version: '2026-03-10', newVersion: '2026-09-01', differences: ['get /notifications: field id changed from string to integer.'] });
    expect(result.status === 'changed' && result.snapshot['get /notifications']).toMatchObject({ fields: { id: ['integer'] } });
  });

  it('should report a newer version as changed even when nothing the app uses differs', async () => {
    serve({
      [CONFIG_URL]: { 'api-versions': { fpt: ['2026-03-10', '2026-09-01'] } },
      [categoryUrl('2026-09-01', 'activity')]: activity(description()),
    });
    expect(await checkRest('2026-03-10', watch)).toMatchObject({ status: 'changed', newVersion: '2026-09-01', differences: [] });
  });

  it('should report a difference on the app version as changed without a new version', async () => {
    serve({
      [CONFIG_URL]: { 'api-versions': { fpt: ['2026-03-10'] } },
      [categoryUrl('2026-03-10', 'activity')]: activity(description({ statusCodes: [{ httpStatusCode: '200' }] })),
    });
    expect(await checkRest('2026-03-10', watch)).toMatchObject({ status: 'changed', newVersion: null, differences: ['get /notifications: status codes changed from 200, 304 to 200.'] });
  });

  it('should be unreadable, naming the URL, when the version list returns an HTTP error', async () => {
    serve({});
    expect(await checkRest('2026-03-10', watch)).toEqual({ status: 'unreadable', url: CONFIG_URL, error: `Fetching ${CONFIG_URL} returned HTTP 404.` });
  });

  it('should be unreadable when the version list was reshaped', async () => {
    serve({ [CONFIG_URL]: { versions: ['2026-03-10'] } });
    expect(await checkRest('2026-03-10', watch)).toMatchObject({ status: 'unreadable', url: CONFIG_URL });
  });

  it('should be unreadable, naming the category file, when it was reshaped', async () => {
    const url = categoryUrl('2026-03-10', 'activity');
    serve({ [CONFIG_URL]: { 'api-versions': { fpt: ['2026-03-10'] } }, [url]: [description()] });
    expect(await checkRest('2026-03-10', watch)).toMatchObject({ status: 'unreadable', url, error: 'Category JSON is not an object.' });
  });

  it('should be unreadable when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await checkRest('2026-03-10', watch)).toEqual({ status: 'unreadable', url: CONFIG_URL, error: 'offline' });
  });
});

describe('formatRest', () => {
  it('should say which version is newest when nothing changed', () => {
    expect(formatRest({ status: 'unchanged', version: '2026-03-10' })).toBe('No change. Version 2026-03-10, newest supported.');
  });

  it('should list a new version before the differences', () => {
    const result = { status: 'changed' as const, version: '2026-03-10', newVersion: '2026-09-01', differences: ['get /user: operation removed.'], snapshot: {} };
    expect(formatRest(result)).toBe('- New version 2026-09-01. The app sends 2026-03-10.\n- get /user: operation removed.');
  });

  it('should name the URL, the error, and the script to fix when a source is unreadable', () => {
    expect(formatRest({ status: 'unreadable', url: 'https://example.test/x.json', error: 'Boom.' })).toBe('⚠️ Source unreadable: https://example.test/x.json\nBoom.\nUpdate the source path or shape check in scripts/api-watch-rest.mjs.');
  });
});
