// Static checks for the skill. They cover what a build cannot see: rules in
// SKILL.md that must not disappear, and whether the reference examples agree
// with each other (an admin page that calls a route the server never defines
// builds fine and fails only in the browser).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { readRepoFile, referenceFiles } from './extract.mjs';

const SKILL = readRepoFile('SKILL.md');
const SERVER = readRepoFile('references', 'server.md');
const ADMIN = readRepoFile('references', 'admin.md');
const FILES = referenceFiles();
const CODE = Object.entries(FILES);

const step = (name, next) => SKILL.match(new RegExp(`## ${name}[\\s\\S]*?(?=## ${next})`))?.[0] ?? '';

describe('frontmatter', () => {
  test('has the name and a description that mentions custom fields', () => {
    const fm = SKILL.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
    assert.match(fm, /^name: strapi-plugin$/m);
    assert.match(fm, /description:/);
    assert.match(fm, /strapi-custom-field/, 'the description must say custom fields go to strapi-custom-field');
  });
});

describe('gates and confirmations', () => {
  test('Step 1b is a gate before any file or command', () => {
    const s = step('Step 1b', 'Step 1c');
    assert.match(s, /\*\*This is a gate\.\*\*/);
    assert.match(s, /never continue\s+with\s+a\s+value\s+that\s+fails/);
  });

  test('paths are single-quoted, and shell-active characters stop the run', () => {
    const s = step('Step 1b', 'Step 1c');
    assert.match(s, /Double quotes do \*\*not\*\* make a path safe/);
    assert.match(s, /contains `\$`, a backtick/);
    assert.ok(!/cd "</.test(SKILL), 'a command still double-quotes a path');
  });

  test('scaffolding checks the target folder and asks before running', () => {
    const s = step('Step 2', 'Step 3');
    assert.match(s, /already exists and is not empty/);
    assert.match(s, /run it only\s+after they agree/);
  });

  test('config/plugins is changed only after the user agrees', () => {
    assert.match(step('Step 5', 'Step 6'), /apply it only after they\s+agree/);
  });
});

describe('Plugin SDK usage', () => {
  test('scaffolds with the Plugin SDK v6, without prompts', () => {
    assert.match(SKILL, /npx @strapi\/sdk-plugin@6 init <plugin-id> --silent/);
  });

  test('adds --noEmit to both typecheck scripts', () => {
    const s = step('Step 2', 'Step 3');
    assert.match(s, /"test:ts:front": "tsc -p admin\/tsconfig\.json --noEmit"/);
    assert.match(s, /"test:ts:back": "tsc -p server\/tsconfig\.json --noEmit"/);
  });

  test('typechecks before building', () => {
    const s = step('Step 6', 'Step 7');
    assert.ok(s.indexOf('test:ts:back') < s.indexOf('run build'), 'typecheck must come before build');
  });
});

describe('custom fields are handed to strapi-custom-field', () => {
  test('Step 4 hands the field over and gives the install command', () => {
    const s = step('Step 4', 'Step 5');
    assert.match(s, /strapi-custom-field/);
    assert.match(s, /Do not write custom field code from this skill/);
    assert.match(s, /npx skills add strapi\/skills --skill strapi-custom-field/);
  });

  test('no reference example registers a custom field itself', () => {
    for (const [path, body] of CODE) {
      assert.ok(!/customFields\.register|addFields\(/.test(body), `${path} registers a custom field`);
    }
  });
});

describe('reference examples follow Strapi 5 practice', () => {
  test('no example uses the v4 Entity Service', () => {
    for (const [path, body] of CODE) {
      assert.ok(!/entityService/.test(body), `${path} uses strapi.entityService`);
    }
  });

  test('database calls happen only in services', () => {
    for (const [path, body] of CODE) {
      if (path.startsWith('server/src/services/')) continue;
      assert.ok(!/strapi\.documents\(/.test(body), `${path} calls the Document Service outside a service`);
    }
  });

  test('no example opens a route with auth: false', () => {
    for (const [path, body] of CODE) {
      assert.ok(!/auth:\s*false/.test(body), `${path} sets auth: false`);
    }
  });

  test('every route handler is a string', () => {
    for (const [path, body] of CODE.filter(([p]) => p.includes('/routes/'))) {
      assert.ok(!/handler:\s*(async|\(|function)/.test(body), `${path} uses a function handler`);
    }
  });

  test('every admin route checks a permission the plugin registers', () => {
    const registered = [...(FILES['server/src/bootstrap.ts'] ?? '').matchAll(/uid: '([^']+)',\s*\n\s*pluginName: '([^']+)'/g)]
      .map((m) => `plugin::${m[2]}.${m[1]}`);
    assert.ok(registered.length > 0, 'bootstrap.ts registers no permission');
    const admin = FILES['server/src/routes/admin/index.ts'];
    const routes = admin.split(/\n    \{\n/).slice(1);
    assert.ok(routes.length > 0, 'no admin routes found');
    for (const r of routes) {
      const action = r.match(/actions: \['([^']+)'\]/)?.[1];
      assert.ok(action, `admin route without admin::hasPermissions:\n${r}`);
      assert.ok(registered.includes(action), `admin route checks ${action}, which bootstrap.ts never registers`);
    }
  });

  test('Content API controller actions sanitize their output', () => {
    const contentApi = FILES['server/src/routes/content-api/index.ts'];
    const controller = FILES['server/src/controllers/link.ts'];
    const handlers = [...contentApi.matchAll(/handler: 'link\.(\w+)'/g)].map((m) => m[1]);
    const listAction = handlers.find((h) => h === 'find');
    assert.ok(listAction, 'no Content API list action found');
    const body = controller.match(new RegExp(`async ${listAction}\\(ctx\\) \\{([\\s\\S]*?)\\n    \\},`))?.[1] ?? '';
    assert.match(body, /contentAPI\.sanitize\.query/);
    assert.match(body, /contentAPI\.sanitize\.output/);
  });

  test('every route handler exists in its controller, and every controller and service is exported', () => {
    const routes = FILES['server/src/routes/admin/index.ts'] + FILES['server/src/routes/content-api/index.ts'];
    for (const [, name, action] of routes.matchAll(/handler: '(\w+)\.(\w+)'/g)) {
      const controller = FILES[`server/src/controllers/${name}.ts`];
      assert.ok(controller, `route handler ${name}.${action} has no server/src/controllers/${name}.ts example`);
      assert.match(controller, new RegExp(`async ${action}\\(ctx\\)`), `route handler ${name}.${action} has no controller action`);
      assert.match(FILES['server/src/controllers/index.ts'], new RegExp(`export default \\{[^}]*\\b${name}\\b`), `controllers/index.ts does not export ${name}`);
    }
    for (const path of Object.keys(FILES).filter((p) => /^server\/src\/services\/(?!index)\w+\.ts$/.test(p))) {
      const name = path.match(/services\/(\w+)\.ts$/)[1];
      assert.match(FILES['server/src/services/index.ts'], new RegExp(`export default \\{[^}]*\\b${name}\\b`), `services/index.ts does not export ${name}`);
    }
  });

  test('every admin call in admin.md has a matching admin route in server.md', () => {
    const routes = [...FILES['server/src/routes/admin/index.ts'].matchAll(/method: '(\w+)',\s*\n\s*path: '([^']+)'/g)]
      .map((m) => `${m[1]} ${m[2]}`);
    const calls = [...ADMIN.matchAll(/\b(get|post|put|del)(?:<[^>]+>)?\(`\/\$\{PLUGIN_ID\}(\/[^`]*)`/g)]
      .map((m) => `${m[1] === 'del' ? 'DELETE' : m[1].toUpperCase()} ${m[2]}`);
    assert.ok(calls.length > 0, 'no admin fetch calls found in admin.md');
    for (const call of new Set(calls)) {
      assert.ok(routes.includes(call), `admin.md calls ${call}, but server.md defines no such admin route`);
    }
  });

  test('fetch client calls pass a response type', () => {
    for (const m of ADMIN.matchAll(/\b(get|post|put)(<[^>]+>)?\(`/g)) {
      assert.ok(m[2], `a ${m[1]}() call in admin.md has no response type, so data is unknown`);
    }
  });

  test('the content-type export key equals singularName', () => {
    const schema = JSON.parse(FILES['server/src/content-types/link/schema.json']);
    assert.match(FILES['server/src/content-types/index.ts'], new RegExp(`^\\s*${schema.info.singularName},`, 'm'));
    assert.match(schema.collectionName, /^bookmarks_/, 'collectionName is not prefixed with the plugin ID');
  });

  test('no deprecated settings API in code examples', () => {
    for (const fence of ADMIN.matchAll(/```(?:typescript|tsx)\n([\s\S]*?)```/g)) {
      assert.ok(!/createSettingSection|addSettingsLinks\(/.test(fence[1]), 'an example uses a deprecated settings API');
    }
  });

  test('the config example reads secrets from env, with a validator', () => {
    const cfg = FILES['server/src/config/index.ts'];
    assert.match(cfg, /default: \(\{ env \}\)/);
    assert.match(cfg, /validator\(/);
  });
});

describe('settings page and plugin store', () => {
  test('the plugin store is used only in services, with the plugin type and name', () => {
    for (const [path, body] of CODE) {
      if (!/strapi\.store\(/.test(body)) continue;
      assert.ok(path.startsWith('server/src/services/'), `${path} uses the plugin store outside a service`);
      assert.match(body, /strapi\.store\(\{ type: 'plugin', name: 'bookmarks' \}\)/);
    }
    assert.ok(FILES['server/src/services/settings.ts'], 'no settings service example');
  });

  test('the settings service checks the input and saves only known keys', () => {
    const service = FILES['server/src/services/settings.ts'];
    assert.match(service, /validate\(input: unknown\)/);
    assert.match(service, /const value: Settings = \{/, 'set() must build the saved value from known keys');
    assert.match(FILES['server/src/controllers/settings.ts'], /ctx\.badRequest\(error\)/);
  });

  test('every link Component in admin/src/index.ts points to a page example with a default export', () => {
    const index = FILES['admin/src/index.ts'];
    assert.ok(index, 'no admin/src/index.ts example');
    for (const [, page] of index.matchAll(/import\('\.\/(pages\/\w+)'\)/g)) {
      if (page === 'pages/App') continue; // the SDK's own page
      const file = FILES[`admin/src/${page}.tsx`];
      assert.ok(file, `index.ts links to ${page}, which admin.md never writes`);
      assert.match(file, /^export default \w+;$/m, `${page}.tsx has no default export`);
    }
  });

  test('links and pages use permissions the server registers', () => {
    const registered = [...(FILES['server/src/bootstrap.ts'] ?? '').matchAll(/uid: '([^']+)',\s*\n\s*pluginName: '([^']+)'/g)]
      .map((m) => `plugin::${m[2]}.${m[1]}`);
    const declared = [...FILES['admin/src/permissions.ts'].matchAll(/action: '([^']+)'/g)].map((m) => m[1]);
    for (const action of declared) assert.ok(registered.includes(action), `permissions.ts uses ${action}, which bootstrap.ts never registers`);
    assert.match(FILES['admin/src/index.ts'], /permissions: PERMISSIONS\.manage/);
    assert.match(FILES['admin/src/index.ts'], /permissions: PERMISSIONS\.settings/);
    assert.match(FILES['admin/src/pages/Settings.tsx'], /<Page\.Protect permissions=\{PERMISSIONS\.settings\}>/);
  });

  test('admin/src/index.ts keeps the SDK registerPlugin and registerTrads', () => {
    const index = FILES['admin/src/index.ts'];
    assert.match(index, /app\.registerPlugin\(\{/);
    assert.match(index, /registerTrads\(\{ locales \}\)/);
    assert.match(index, /export default plugin;/);
  });

  test('every translation id used in the admin examples is in en.json', () => {
    const en = JSON.parse(FILES['admin/src/translations/en.json']);
    const ids = new Set();
    for (const [path, body] of CODE.filter(([p]) => p.startsWith('admin/'))) {
      for (const m of body.matchAll(/getTranslation\('([^']+)'\)/g)) ids.add(m[1]);
      for (const m of body.matchAll(/id: `\$\{PLUGIN_ID\}\.([^`]+)`/g)) ids.add(m[1]);
    }
    for (const id of ids) assert.ok(id in en, `translation id ${id} is missing from en.json`);
  });
});

describe('security checklist', () => {
  test('covers public routes, sanitizing, permissions, validation and secrets', () => {
    const s = step('Step 7', 'Step 8');
    for (const topic of [/auth: false/, /sanitiz/, /admin::hasPermissions/, /validated in the service/, /environment\s+variables/]) {
      assert.match(s, topic);
    }
  });

  test('server.md says a registered permission alone protects nothing', () => {
    assert.match(SERVER, /registered but not checked\s+on a route protects nothing/);
  });
});
