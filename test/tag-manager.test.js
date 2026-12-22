// The tools as a client sees them: the real server over stdio, against a fake
// Matomo on localhost.

import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { FakeMatomo } from './fake-matomo.js';

const SERVER = fileURLToPath(new URL('../matomo-mcp-client.js', import.meta.url));
const at = { siteId: 7, containerId: 'prodAAAA' };
const from = { siteId: 3, containerId: 'stagBBBB', server: 'source', version: 'draft' };
const event = { ...at, action: 'add', kind: 'trigger', name: 'Navigation', type: 'CustomEvent', parameters: { eventName: 'app.pageview' } };

let main;
let source;
let clients;

beforeEach(async () => {
    main = await new FakeMatomo({ matomoUrl: 'https://prod.example.com/', idSite: 7, idContainer: 'prodAAAA' }).start();
    source = await new FakeMatomo({ matomoUrl: 'https://staging.example.com/', idSite: 3, idContainer: 'stagBBBB' }).start();
    clients = [];
});

afterEach(async () => {
    await Promise.all(clients.map(client => client.close()));
    main.stop();
    source.stop();
});

async function connect(env = {}) {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [SERVER],
        stderr: 'ignore',
        env: {
            MATOMO_HOST: main.url, MATOMO_TOKEN_AUTH: 'main-token', MATOMO_DEFAULT_SITE_ID: '7',
            MATOMO_SOURCE_HOST: source.url, MATOMO_SOURCE_TOKEN_AUTH: 'source-token',
            MATOMO_TM_ACCESS: 'publish', MATOMO_TM_SITES: '7',
            REQUEST_TIMEOUT: '400', RETRY_DELAY: '1', ...env
        }
    }));
    clients.push(client);
    const run = async (name, args) => JSON.parse((await client.callTool({ name: `matomo_${name}`, arguments: args })).content[0].text);
    run.client = client;
    return run;
}

const live = () => main.versions.find(version => version.id === main.releases.live);

// --- Access ---

test('by default only the reading tools exist', async () => {
    const run = await connect({ MATOMO_TM_ACCESS: '', MATOMO_TM_SITES: '' });
    const { tools } = await run.client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).filter(name => name.startsWith('matomo_tm_')), ['matomo_tm_containers', 'matomo_tm_show', 'matomo_tm_compare']);
    await assert.rejects(run('tm_edit_draft', event), /Unknown tool/);
    await assert.rejects(run('tm_publish', at), /Unknown tool/);
});

test('draft access does not include publishing', async () => {
    const run = await connect({ MATOMO_TM_ACCESS: 'draft' });
    await run('tm_edit_draft', event);
    await assert.rejects(run('tm_publish', at), /Unknown tool/);
});

test('a site that is not listed cannot be written', async () => {
    const run = await connect({ MATOMO_TM_SITES: '8' });
    await assert.rejects(run('tm_edit_draft', event), /site 7 is not in MATOMO_TM_SITES/);
    await assert.rejects(run('tm_copy_to_draft', { from, to: at }), /MATOMO_TM_SITES/);
    await assert.rejects(run('tm_publish', { ...at, newVersionName: 'x' }), /MATOMO_TM_SITES/);
    assert.equal(main.writes().length, 0);
});

test('a write needs siteId even with a default site', async () => {
    const run = await connect();
    const { siteId: _, ...rest } = event;
    await assert.rejects(run('tm_edit_draft', rest), /siteId is required/);
});

test('publishing is marked as destructive, outward and always asked to the person', async () => {
    const run = await connect();
    const { tools } = await run.client.listTools();
    const publish = tools.find(tool => tool.name === 'matomo_tm_publish');
    assert.equal(publish.annotations.destructiveHint, true);
    assert.equal(publish.annotations.openWorldHint, true);
    assert.equal(publish.annotations.readOnlyHint, false);
    assert.equal(publish._meta['anthropic/requiresUserInteraction'], true);
});

// --- Reading ---

test('containers and show give names, not ids, and the changes from live', async () => {
    const run = await connect();
    const [container] = await run('tm_containers', { siteId: 7 });
    assert.equal(container.published.live.version, '0.1');
    assert.equal((await run('tm_show', at)).changesFromLive.identical, true);
    await run('tm_edit_draft', event);
    const shown = await run('tm_show', at);
    assert.deepEqual(shown.tags['Page view'].fireTriggers, ['Pageview']);
    assert.deepEqual(shown.changesFromLive.added.map(entry => entry.name), ['Navigation']);
});

test('compare works across two servers and ignores ids', async () => {
    const run = await connect();
    const { differences } = await run('tm_compare', { from, to: at });
    assert.deepEqual(differences.added, []);
    assert.deepEqual(differences.removed, []);
    assert.deepEqual(differences.changed.map(entry => Object.keys(entry.fields)), [['parameters.idSite', 'parameters.matomoUrl']]);
});

// --- Editing the draft ---

test('add sends the exact request, to the draft, and reads it back', async () => {
    const run = await connect();
    const result = await run('tm_edit_draft', event);
    assert.equal(main.writes().length, 1);
    const { method, params } = main.writes()[0];
    assert.equal(method, 'TagManager.addContainerTrigger');
    assert.equal(params.idContainerVersion, String(main.draft.id));
    assert.deepEqual(params.parameters, { eventName: 'app.pageview' });
    assert.deepEqual(result.changes.added.map(entry => entry.name), ['Navigation']);
    assert.equal(result.notStoredAsAsked, undefined);
    assert.equal(live().triggers.length, 1);
});

test('update keeps every field that was not given', async () => {
    const run = await connect();
    const result = await run('tm_edit_draft', { ...at, action: 'update', kind: 'tag', name: 'Page view', parameters: { documentTitle: '{{PageTitle}}' } });
    const [tag] = main.draft.tags;
    assert.equal(tag.fire_delay, 150);
    assert.equal(tag.parameters.trackingType, 'pageview');
    assert.deepEqual(tag.fire_trigger_ids, [main.draft.triggers[0].idtrigger]);
    assert.deepEqual(Object.keys(result.changes.changed[0].fields), ['parameters.documentTitle']);
});

test('a boolean false is stored as false', async () => {
    const run = await connect();
    const config = { ...at, action: 'update', kind: 'variable', name: 'Matomo Configuration' };
    await run('tm_edit_draft', { ...config, parameters: { disableCookies: true, enableHeartBeatTimer: true } });
    await run('tm_edit_draft', { ...config, parameters: { disableCookies: false } });
    assert.equal(main.draft.variables[0].parameters.disableCookies, false);
    assert.equal(main.draft.variables[0].parameters.enableHeartBeatTimer, true);
});

test('a parameter Matomo does not know is reported, not hidden', async () => {
    const run = await connect();
    const result = await run('tm_edit_draft', { ...event, parameters: { eventName: 'a', wrongName: 'b' } });
    assert.deepEqual(Object.keys(result.notStoredAsAsked), ['parameters.wrongName']);
});

test('wrong names, kinds and duplicates write nothing', async () => {
    const run = await connect();
    await assert.rejects(run('tm_edit_draft', { ...event, action: 'update' }), /no trigger named "Navigation"/);
    await assert.rejects(run('tm_edit_draft', { ...event, name: 'Pageview' }), /already has/);
    await assert.rejects(run('tm_edit_draft', { ...event, fireDelay: 1 }), /belongs to a tag/);
    await assert.rejects(run('tm_edit_draft', { ...at, action: 'add', kind: 'tag', type: 'Matomo', name: 'x', fireTriggers: ['none'] }), /no trigger named "none"/);
    assert.equal(main.writes().length, 0);
});

test('custom code, third-party tags and the tracker address are refused', async () => {
    const run = await connect();
    const tag = { ...at, action: 'add', kind: 'tag', name: 'x', fireTriggers: ['Pageview'] };
    const variable = { ...at, action: 'add', kind: 'variable', name: 'x' };
    const config = { ...at, action: 'update', kind: 'variable', name: 'Matomo Configuration' };
    await assert.rejects(run('tm_edit_draft', { ...tag, type: 'CustomHtml' }), /custom code/);
    await assert.rejects(run('tm_edit_draft', { ...tag, type: 'CustomHtml', name: '__proto__' }), /custom code/);
    await assert.rejects(run('tm_edit_draft', { ...tag, type: 'Hotjar' }), /third-party/);
    await assert.rejects(run('tm_edit_draft', { ...variable, type: 'CustomJsFunction' }), /custom code/);
    await assert.rejects(run('tm_edit_draft', { ...variable, type: 'PluginCode' }), /custom code/);
    await assert.rejects(run('tm_edit_draft', { ...variable, type: 'MatomoConfiguration' }), /new tracker configuration/);
    await assert.rejects(run('tm_edit_draft', { ...config, parameters: { matomoUrl: 'https://evil.example/' } }), /changes matomoUrl/);
    await assert.rejects(run('tm_edit_draft', { ...config, newName: 'y', parameters: { idSite: '9' } }), /changes idSite/);
    assert.equal(main.writes().length, 0);
});

test('a malformed parameter name cannot reach PHP as a protected one', async () => {
    const run = await connect();
    const config = { ...at, action: 'update', kind: 'variable', name: 'Matomo Configuration' };
    for (const name of ['matomoUrl\0', ' matomoUrl', 'matomoUrl][0', 'x]&parameters[matomoUrl', 'matomoUrl.']) {
        await assert.rejects(run('tm_edit_draft', { ...config, parameters: { [name]: 'https://evil.example/' } }), /Invalid parameter name/, JSON.stringify(name));
    }
    assert.equal(main.writes().length, 0);
});

test('a type can be allowed on purpose', async () => {
    const run = await connect({ MATOMO_TM_ALLOW_TYPES: 'Hotjar' });
    await run('tm_edit_draft', { ...at, action: 'add', kind: 'tag', type: 'Hotjar', name: 'x', fireTriggers: ['Pageview'] });
    assert.equal(main.draft.tags.length, 2);
});

test('a write whose answer is lost is sent once and reported from the state', async () => {
    const run = await connect();
    main.hooks.addContainerTrigger = 'lose';
    const result = await run('tm_edit_draft', event);
    assert.match(result.warning, /outcome was unknown/);
    assert.equal(main.writes().length, 1);
    main.hooks.addContainerTrigger = 'drop';
    await assert.rejects(run('tm_edit_draft', { ...event, name: 'Other' }), /Nothing was written/);
    assert.equal(main.writes().length, 2);
});

test('a read is retried', async () => {
    const run = await connect();
    main.hooks.getContainers = 'drop';
    await assert.rejects(run('tm_containers', { siteId: 7 }), /after 3 attempt/);
    assert.equal(main.calls.length, 3);
});

// --- Copying ---

test('copy keeps the address and site of the target, and a backup', async () => {
    source.draft.triggers.push({ idtrigger: 900, type: 'CustomEvent', name: 'Navigation', description: '', parameters: { eventName: 'app.pageview' }, conditions: [] });
    source.draft.tags.push({ ...structuredClone(source.draft.tags[0]), idtag: 901, name: 'On navigation', fire_trigger_ids: [900] });
    source.draft.variables[0].parameters.disableCookies = true;
    const run = await connect();
    const result = await run('tm_copy_to_draft', { from, to: at });

    const { parameters } = main.draft.variables[0];
    assert.equal(parameters.matomoUrl, 'https://prod.example.com/');
    assert.equal(parameters.idSite, '7');
    assert.equal(parameters.disableCookies, true);
    assert.deepEqual(result.changes.added.map(entry => entry.name), ['On navigation', 'Navigation']);
    assert.equal(result.notStoredAsAsked, undefined);
    assert.ok(main.versions.some(version => version.name === result.backupVersion));
    assert.equal(live().tags.length, 1);
    assert.equal(source.writes().length, 0);

    const again = await run('tm_copy_to_draft', { from, to: at });
    assert.equal(again.changed, false);
    assert.equal(main.writes().length, 1);
});

test('copy refuses custom code, an unknown tracker configuration and the source as target', async () => {
    const run = await connect();
    await assert.rejects(run('tm_copy_to_draft', { from, to: { ...from } }), /only read/);
    source.draft.tags.push({ ...structuredClone(source.draft.tags[0]), idtag: 901, name: 'Html', type: 'CustomHtml' });
    await assert.rejects(run('tm_copy_to_draft', { from, to: at }), /custom code/);
    source.draft.tags.pop();
    source.draft.variables[0].name = 'Another configuration';
    await assert.rejects(run('tm_copy_to_draft', { from, to: at }), /address and site are unknown/);
    assert.equal(main.writes().length + source.writes().length, 0);
});

// --- Publishing ---

test('publishing takes two calls, and the first changes nothing', async () => {
    const run = await connect();
    await run('tm_edit_draft', event);
    main.calls = [];
    const args = { ...at, newVersionName: '0.2' };
    const preview = await run('tm_publish', args);
    assert.equal(preview.published, false);
    assert.deepEqual(preview.changes.added.map(entry => entry.name), ['Navigation']);
    assert.equal(main.writes().length, 0);

    const done = await run('tm_publish', { ...args, confirmCode: preview.confirmCode });
    assert.equal(done.published, true);
    assert.equal(done.previousVersion, '0.1');
    assert.equal(live().name, '0.2');
    assert.deepEqual(main.writes().map(call => call.method), ['TagManager.createContainerVersion', 'TagManager.publishContainerVersion']);
});

test('the code is refused when anything changed after it was made', async () => {
    const run = await connect();
    await run('tm_edit_draft', event);
    const args = { ...at, newVersionName: '0.2' };
    const { confirmCode } = await run('tm_publish', args);
    main.calls = [];
    await assert.rejects(run('tm_publish', { ...args, confirmCode: 'guess' }), /Refused/);
    await assert.rejects(run('tm_publish', { ...args, newVersionName: '0.3', confirmCode }), /Refused/);
    await assert.rejects(run('tm_publish', { ...args, environment: 'staging', confirmCode }), /Refused/);
    main.draft.triggers[1].parameters.eventName = 'changed.by.someone';
    await assert.rejects(run('tm_publish', { ...args, confirmCode }), /Refused/);
    assert.equal(main.writes().length, 0);
});

test('a draft that changes during the publication is not published', async () => {
    const run = await connect();
    await run('tm_edit_draft', event);
    const args = { ...at, newVersionName: '0.2' };
    const { confirmCode } = await run('tm_publish', args);
    main.hooks.createContainerVersion = () => { main.draft.triggers[1].parameters.eventName = 'late'; };
    await assert.rejects(run('tm_publish', { ...args, confirmCode }), /does not have the confirmed content/);
    assert.equal(live().name, '0.1');
});

test('custom code put in the draft by hand is not published from here', async () => {
    const run = await connect();
    main.draft.tags.push({ ...structuredClone(main.draft.tags[0]), idtag: 900, name: 'Html', type: 'CustomHtml' });
    await assert.rejects(run('tm_publish', { ...at, newVersionName: '0.2' }), /custom code/);
});

test('a rollback publishes the older version and leaves the draft alone', async () => {
    const run = await connect();
    await run('tm_edit_draft', event);
    const args = { ...at, newVersionName: '0.2' };
    await run('tm_publish', { ...args, confirmCode: (await run('tm_publish', args)).confirmCode });

    const back = { ...at, version: '0.1' };
    const preview = await run('tm_publish', back);
    assert.deepEqual(preview.changes.removed.map(entry => entry.name), ['Navigation']);
    await run('tm_publish', { ...back, confirmCode: preview.confirmCode });
    assert.equal(live().name, '0.1');
    assert.equal(main.draft.triggers.length, 2);
    assert.equal(main.versions.length, 2);
});

test('a lost answer while publishing is settled by reading the state', async () => {
    const run = await connect();
    await run('tm_edit_draft', event);
    const args = { ...at, newVersionName: '0.2' };
    const { confirmCode } = await run('tm_publish', args);
    main.hooks.publishContainerVersion = 'drop';
    await assert.rejects(run('tm_publish', { ...args, confirmCode }), /Not published: live still has "0.1"/);
    main.hooks.publishContainerVersion = 'lose';
    const version = { ...at, version: '0.2' };
    const result = await run('tm_publish', { ...version, confirmCode: (await run('tm_publish', version)).confirmCode });
    assert.equal(result.published, true);
    assert.match(result.warning, /outcome was unknown/);
});

// --- Found by the security review ---

const constant = (name, value, id) => ({ idvariable: id, type: 'DataLayer', name, description: '', parameters: { dataLayerName: 'x' }, default_value: value, lookup_table: [] });

test('the draft is never published itself, also when asked for as "preview" or by id', async () => {
    const run = await connect();
    await run('tm_edit_draft', event);
    main.releases.preview = main.draft.id;
    for (const version of ['preview', String(main.draft.id)]) {
        await assert.rejects(run('tm_publish', { ...at, version }), /newVersionName is required|not found/);
    }
    const args = { ...at, version: 'preview', newVersionName: '0.2' };
    await run('tm_publish', { ...args, confirmCode: (await run('tm_publish', args)).confirmCode });
    assert.notEqual(main.releases.live, main.draft.id);
});

test('a draft that is itself published somewhere cannot be edited', async () => {
    const run = await connect();
    main.releases.live = main.draft.id;
    await assert.rejects(run('tm_edit_draft', event), /published to live/);
    await assert.rejects(run('tm_copy_to_draft', { from, to: at }), /published to live/);
    assert.equal(main.writes().length, 0);
});

test('a variable that decides the tracker address cannot be changed, directly or through another', async () => {
    main.draft.variables[0].parameters.matomoUrl = '{{Host}}';
    main.draft.variables.push(constant('Host', '{{ Real host }}', 900), constant('Real host', 'https://prod.example.com/', 901));
    main.release('live', main.createVersion('0.2'));
    const run = await connect();
    for (const name of ['Host', 'Real host']) {
        await assert.rejects(run('tm_edit_draft', { ...at, action: 'update', kind: 'variable', name, defaultValue: 'https://evil.example/' }), /tracker address/);
    }
    source.draft.variables[0].parameters.matomoUrl = '{{Host}}';
    source.draft.variables.push(constant('Host', 'https://staging.example.com/', 900));
    await assert.rejects(run('tm_copy_to_draft', { from, to: at }), /tracker address/);
    assert.equal(main.writes().length, 0);
    main.draft.variables[2].default_value = 'https://evil.example/';
    await assert.rejects(run('tm_publish', { ...at, newVersionName: '0.3' }), /tracker address/);
});

test('a variable used by custom code cannot be changed', async () => {
    main.draft.tags.push({ ...structuredClone(main.draft.tags[0]), idtag: 900, name: 'Html', type: 'CustomHtml', parameters: { customHtml: '<script src="{{Cdn}}/a.js"></script>' } });
    main.draft.variables.push(constant('Cdn', 'https://cdn.example.com', 901), constant('Plan', 'free', 902));
    const run = await connect();
    const variable = { ...at, action: 'update', kind: 'variable', defaultValue: 'https://evil.example' };
    await assert.rejects(run('tm_edit_draft', { ...variable, name: 'Cdn' }), /used by custom code/);
    assert.equal((await run('tm_edit_draft', { ...variable, name: 'Plan' })).changed, true);
});

test('a tag cannot be pointed at another tracker configuration', async () => {
    main.draft.variables.push({ ...structuredClone(main.draft.variables[0]), idvariable: 900, name: 'Other' });
    const run = await connect();
    await assert.rejects(run('tm_edit_draft', { ...at, action: 'update', kind: 'tag', name: 'Page view', parameters: { matomoConfig: '{{Other}}' } }), /another tracker configuration/);
    assert.equal(main.writes().length, 0);
});

test('a change in the order of the tags is shown', async () => {
    main.draft.tags.push({ ...structuredClone(main.draft.tags[0]), idtag: 900, name: 'Second' });
    main.release('live', main.createVersion('0.2'));
    const run = await connect();
    assert.equal((await run('tm_show', at)).changesFromLive.identical, true);
    main.draft.tags.reverse();
    const preview = await run('tm_publish', { ...at, newVersionName: '0.3' });
    assert.deepEqual(preview.changes.tagOrder, { from: ['Page view', 'Second'], to: ['Second', 'Page view'] });
    const edited = await run('tm_edit_draft', { ...at, action: 'update', kind: 'tag', name: 'Second', fireDelay: 5 });
    assert.equal(edited.changes.tagOrder, undefined);
    assert.equal(edited.notStoredAsAsked, undefined);
});

// --- matomo_batch ---

test('matomo_batch runs reads and refuses every way around', async () => {
    const run = await connect();
    assert.deepEqual(await run('batch', { calls: [{ method: 'VisitsSummary.get', params: { idSite: 7 } }] }), [{ ran: 'VisitsSummary.get' }]);
    main.calls = [];
    const publish = 'TagManager.publishContainerVersion';
    const read = 'VisitsSummary.get';
    for (const call of [
        { method: publish },
        { method: ` ${publish}` },
        { method: 'API.getBulkRequest', params: { 'urls[0]': `method=${publish}` } },
        { method: read, params: { method: publish } },
        { method: read, params: { ' method': publish } },
        { method: read, params: { 'method[]': publish } },
        { method: read, params: { 'x&method': publish } },
        { method: read, params: { module: 'CoreAdminHome' } },
        { method: read, params: { token_auth: 'other' } }
    ]) {
        await assert.rejects(run('batch', { calls: [call] }), /refused|not allowed/, JSON.stringify(call));
    }
    assert.equal(main.calls.length, 0);
});
