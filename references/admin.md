# Admin code patterns

All examples use a plugin with the ID `bookmarks`. Replace it with the user's
plugin ID. Files live in `admin/src/` of the plugin. Sources:
https://docs.strapi.io/cms/plugins-development/admin-panel-api and the pages it
links to.

## Contents

- Entry file
- Calling the plugin's API
- Admin page
- Settings page
- Permissions
- Translations
- Other extension points

## Entry file

The Plugin SDK generates `admin/src/index.ts` with `register` (adds a menu link
and registers the plugin) and `registerTrads` (loads translations). Add new
links in `register`. Add links to settings sections Strapi already has in
`bootstrap`.

The SDK also generates `pluginId.ts` (`PLUGIN_ID`), `utils/getTranslation.ts`,
`components/PluginIcon.tsx`, `components/Initializer.tsx`, and
`pages/App.tsx` with `pages/HomePage.tsx`. Reuse them.

Below is the SDK's `index.ts` with two changes: the menu link is hidden from
users without the plugin's permission, and the plugin gets a settings section
of its own. `registerPlugin` and `registerTrads` are as the SDK wrote them.

`admin/src/index.ts`:

```typescript
import { getTranslation } from './utils/getTranslation';
import { PLUGIN_ID } from './pluginId';
import { Initializer } from './components/Initializer';
import { PluginIcon } from './components/PluginIcon';
import { PERMISSIONS } from './permissions';

import type { StrapiApp } from '@strapi/strapi/admin';

const plugin: StrapiApp['appPlugins'][string] = {
  register(app) {
    app.addMenuLink({
      to: `plugins/${PLUGIN_ID}`,
      icon: PluginIcon,
      intlLabel: {
        id: `${PLUGIN_ID}.plugin.name`,
        defaultMessage: 'Bookmarks',
      },
      Component: () => import('./pages/App'),
      permissions: PERMISSIONS.manage,
    });

    app.addSettingsLink(
      {
        id: PLUGIN_ID,
        intlLabel: { id: `${PLUGIN_ID}.settings.section`, defaultMessage: 'Bookmarks' },
      },
      [
        {
          id: 'general',
          to: `${PLUGIN_ID}/general`, // relative to /settings, no "settings/" prefix
          intlLabel: { id: `${PLUGIN_ID}.settings.general`, defaultMessage: 'General' },
          Component: () => import('./pages/Settings'),
          permissions: PERMISSIONS.settings,
        },
      ],
    );

    app.registerPlugin({
      id: PLUGIN_ID,
      initializer: Initializer,
      isReady: false,
      name: PLUGIN_ID,
    });
  },

  registerTrads({ locales }) {
    return Promise.all(
      locales.map(async (locale) => {
        try {
          const { default: data } = (await import(`./translations/${locale}.json`)) as {
            default: Record<string, string>;
          };

          const newData: Record<string, string> = {};
          for (const key of Object.keys(data)) {
            newData[getTranslation(key)] = data[key];
          }

          return { data: newData, locale };
        } catch {
          return { data: {}, locale };
        }
      })
    );
  },
};

export default plugin;
```

## Calling the plugin's API

Use the admin fetch client from `@strapi/strapi/admin`. It adds the logged-in
admin's token and refreshes it on a 401. Never use raw `fetch` or axios for the
plugin's own routes.

- Inside a React component: `useFetchClient()`. It cancels requests when the
  component unmounts.
- Anywhere else: `getFetchClient()`.

Both return `get`, `post`, `put` and `del` (not `delete`). Each resolves to
`{ data }`, the parsed JSON body. Pass the response type, as in
`get<Link[]>(...)`: without it, `data` is `unknown` and the typecheck fails. Admin routes are called by their path without
`/api`: a route `GET /links` in the plugin `bookmarks` is `get('/bookmarks/links')`.

`admin/src/api.ts`:

```typescript
import { getFetchClient } from '@strapi/strapi/admin';

import { PLUGIN_ID } from './pluginId';

export type Link = { documentId: string; title: string; url: string };

export const listLinks = async (): Promise<Link[]> => {
  const { get } = getFetchClient();
  const { data } = await get<Link[]>(`/${PLUGIN_ID}/links`);
  return data;
};

export const createLink = async (link: { title: string; url: string }): Promise<Link> => {
  const { post } = getFetchClient();
  const { data } = await post<Link>(`/${PLUGIN_ID}/links`, link);
  return data;
};
```

## Admin page

The SDK's menu link already opens `pages/App.tsx`, which routes to
`HomePage.tsx`. Build the page there with `@strapi/design-system` components and
`Layouts` and `Page` from `@strapi/strapi/admin`.

`admin/src/pages/HomePage.tsx`:

```tsx
import { useEffect, useState } from 'react';
import { Box, Typography } from '@strapi/design-system';
import { Layouts, Page, useFetchClient } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { PLUGIN_ID } from '../pluginId';
import { getTranslation } from '../utils/getTranslation';

type Link = { documentId: string; title: string; url: string };

const HomePage = () => {
  const { formatMessage } = useIntl();
  const { get } = useFetchClient();
  const [links, setLinks] = useState<Link[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    get<Link[]>(`/${PLUGIN_ID}/links`)
      .then(({ data }) => setLinks(data))
      .catch(() => setError(true));
  }, [get]);

  if (error) return <Page.Error />;
  if (!links) return <Page.Loading />;

  return (
    <Page.Main>
      <Layouts.Header title={formatMessage({ id: getTranslation('plugin.name'), defaultMessage: 'Bookmarks' })} />
      <Layouts.Content>
        {links.map((link) => (
          <Box key={link.documentId} paddingBottom={2}>
            <Typography>{link.title}</Typography>
          </Box>
        ))}
      </Layouts.Content>
    </Page.Main>
  );
};

export { HomePage };
```

Rules:

- Lay out pages with Design System components and their props (`padding`,
  `gap`, `background`), not inline `style`.
- Use `Page.Loading` and `Page.Error` for the loading and error states.
- A page module referenced by a menu link's `Component` must have a **default**
  export: `Component: () => import('./pages/App')`.

## Settings page

Use `addSettingsLink`. The deprecated `createSettingSection` and
`addSettingsLinks` still work but new code must not use them.

A settings page has an admin part and a server part:

1. A link to the page, in a new section of the plugin's own. It is added in
   `register` (see the Entry file above), and the page opens at
   `/admin/settings/<plugin-id>/general`.
2. The page, below. It loads the saved settings, lets the user change them and
   saves them.
3. The server part: a plugin store service, a controller, `GET` and
   `PUT /settings` admin routes and a `settings.manage` permission
   (`references/server.md` → Plugin store).

`admin/src/pages/Settings.tsx`:

```tsx
import { useEffect, useState, type ChangeEvent } from 'react';
import { Box, Button, Field, Flex, NumberInput, Toggle } from '@strapi/design-system';
import { Layouts, Page, useFetchClient, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { PERMISSIONS } from '../permissions';
import { PLUGIN_ID } from '../pluginId';
import { getTranslation } from '../utils/getTranslation';

type Settings = { pageSize: number; openInNewTab: boolean };

const SettingsForm = () => {
  const { formatMessage } = useIntl();
  const { get, put } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    get<Settings>(`/${PLUGIN_ID}/settings`)
      .then(({ data }) => setSettings(data))
      .catch(() => setError(true));
  }, [get]);

  if (error) return <Page.Error />;
  if (!settings) return <Page.Loading />;

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await put<Settings>(`/${PLUGIN_ID}/settings`, settings);
      setSettings(data);
      toggleNotification({
        type: 'success',
        message: formatMessage({ id: getTranslation('settings.saved'), defaultMessage: 'Settings saved' }),
      });
    } catch {
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: getTranslation('settings.error'), defaultMessage: 'Settings could not be saved' }),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Page.Main>
      <Layouts.Header
        title={formatMessage({ id: getTranslation('settings.general'), defaultMessage: 'General' })}
        primaryAction={
          <Button onClick={save} loading={saving}>
            {formatMessage({ id: getTranslation('settings.save'), defaultMessage: 'Save' })}
          </Button>
        }
      />
      <Layouts.Content>
        <Box background="neutral0" padding={6} shadow="filterShadow" hasRadius>
          <Flex direction="column" alignItems="stretch" gap={4}>
            <Field.Root name="pageSize">
              <Field.Label>
                {formatMessage({ id: getTranslation('settings.pageSize'), defaultMessage: 'Links per page' })}
              </Field.Label>
              <NumberInput
                value={settings.pageSize}
                disabled={saving}
                onValueChange={(value: number | undefined) => setSettings({ ...settings, pageSize: value ?? 1 })}
              />
            </Field.Root>
            <Field.Root name="openInNewTab">
              <Field.Label>
                {formatMessage({ id: getTranslation('settings.openInNewTab'), defaultMessage: 'Open links in a new tab' })}
              </Field.Label>
              <Toggle
                checked={settings.openInNewTab}
                disabled={saving}
                onLabel={formatMessage({ id: getTranslation('settings.on'), defaultMessage: 'On' })}
                offLabel={formatMessage({ id: getTranslation('settings.off'), defaultMessage: 'Off' })}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  setSettings({ ...settings, openInNewTab: event.target.checked })
                }
              />
            </Field.Root>
          </Flex>
        </Box>
      </Layouts.Content>
    </Page.Main>
  );
};

const SettingsPage = () => (
  <Page.Protect permissions={PERMISSIONS.settings}>
    <SettingsForm />
  </Page.Protect>
);

export default SettingsPage;
```

Rules:

- The page module must have a **default** export, like every page a link's
  `Component` imports.
- Type the parameters of Design System callbacks (`onValueChange`, `onChange`)
  yourself. The SDK's `admin/custom.d.ts` declares `@strapi/design-system` as an
  untyped module, so TypeScript cannot infer them and `test:ts:front` fails
  with "implicitly has an 'any' type".
- Disable the inputs while a save is in progress. The save's reply replaces
  the form's values, so an edit made during the save would be lost.
- Wrap the page in `<Page.Protect>` with the same permission as the link and
  the routes. The link's `permissions` only hides the link.
- The server checks the input again. The form's checks are for the user's
  convenience, not for safety.

A link in a section Strapi already has (for example `global`), in `bootstrap`.
It uses the same permission as the page, so a role without that permission
does not see the link:

```typescript
import { PERMISSIONS } from './permissions';
import { PLUGIN_ID } from './pluginId';

// inside the plugin object in admin/src/index.ts
bootstrap(app) {
  app.addSettingsLink('global', {
    id: PLUGIN_ID,
    to: PLUGIN_ID,
    intlLabel: { id: `${PLUGIN_ID}.settings.link`, defaultMessage: 'Bookmarks' },
    Component: () => import('./pages/Settings'),
    permissions: PERMISSIONS.settings,
  });
},
```

Settings a user changes at runtime are stored by the plugin, usually through an
admin route and the plugin store (`strapi.store({ type: 'plugin', name:
PLUGIN_ID })`) or a plugin content-type. Values that only change between
deployments belong in the plugin configuration instead (`references/server.md`
→ Configuration).

## Permissions

The server side (registering the action and checking it on routes) is in
`references/server.md` → Permissions. The admin side only hides UI.

`admin/src/permissions.ts`:

```typescript
export const PERMISSIONS = {
  manage: [{ action: 'plugin::bookmarks.links.manage', subject: null }],
  settings: [{ action: 'plugin::bookmarks.settings.manage', subject: null }],
};
```

Protect a page:

```tsx
import { Page } from '@strapi/strapi/admin';

import { PERMISSIONS } from '../permissions';

const ProtectedHomePage = () => (
  <Page.Protect permissions={PERMISSIONS.manage}>
    <HomePage />
  </Page.Protect>
);
```

Hide the menu link from users without the permission: pass
`permissions: PERMISSIONS.manage` to `addMenuLink`.

Show or hide a part of a page with `useRBAC`:

```tsx
import { useRBAC } from '@strapi/strapi/admin';

const { allowedActions: { canManage } } = useRBAC(PERMISSIONS);
```

`useRBAC` turns each key of the object into `can<Key>`.

## Translations

Put every label in `admin/src/translations/en.json` without the plugin prefix.
The SDK creates the file empty (`{}`).

`admin/src/translations/en.json`:

```json
{
  "plugin.name": "Bookmarks",
  "settings.section": "Bookmarks",
  "settings.general": "General",
  "settings.save": "Save",
  "settings.saved": "Settings saved",
  "settings.error": "Settings could not be saved",
  "settings.pageSize": "Links per page",
  "settings.openInNewTab": "Open links in a new tab",
  "settings.on": "On",
  "settings.off": "Off",
  "settings.link": "Bookmarks"
}
```

Read it with `formatMessage({ id: getTranslation('plugin.name'), defaultMessage: 'Bookmarks' })`.
The SDK's `registerTrads` adds the `<plugin-id>.` prefix when it loads the file,
so keys from different plugins never collide. Labels passed to `intlLabel` use
the full prefixed id (`${PLUGIN_ID}.plugin.name`).

## Other extension points

Use these only when the user asks for them. Read the docs page first.

| Goal | API | Docs |
|---|---|---|
| A panel or action in the Content Manager edit view | `addEditViewSidePanel`, `addDocumentAction`, `addDocumentHeaderAction`, `addBulkAction` | https://docs.strapi.io/cms/plugins-development/content-manager-apis |
| A component in a predefined admin area | `getPlugin('content-manager').injectComponent()` | https://docs.strapi.io/cms/plugins-development/admin-injection-zones |
| Reuse the Media Library dialog | `useStrapiApp` component registry | https://docs.strapi.io/cms/plugins-development/guides/reuse-admin-panel-components |
| Tools for Strapi's MCP server | `strapi.ai.mcp` in `register()` | https://docs.strapi.io/cms/plugins-development/extend-mcp-server |
