// A small Matomo: enough of the TagManager API to run the tools against, over
// HTTP and without network access. It keeps the behaviours that matter here:
// an update replaces the whole item, an import empties the draft first, ids
// differ between versions, and unknown parameters are dropped.

import http from 'node:http';
import https from 'node:https';

const CONFIG_PARAMS = ['matomoUrl', 'idSite', 'disableCookies', 'enableHeartBeatTimer', 'jsEndpoint', 'customRequestProcessing'];
const TYPES = {
    tag: { Matomo: ['matomoConfig', 'trackingType', 'documentTitle', 'customUrl'], CustomHtml: ['customHtml'], Hotjar: ['siteId'] },
    trigger: { PageView: [], CustomEvent: ['eventName'] },
    variable: { MatomoConfiguration: CONFIG_PARAMS, DataLayer: ['dataLayerName'], CustomJsFunction: ['jsFunction'], PluginCode: ['code'] }
};
const CUSTOM = ['CustomHtml', 'CustomJsFunction', 'PluginCode'];

// PHP's reading of a[b][0]=c
export function parsePhp(text) {
    const out = {};
    for (const [rawKey, value] of new URLSearchParams(text)) {
        const key = rawKey.replace(/^ +/, '');
        const path = [key.split('[')[0], ...[...key.matchAll(/\[([^\]]*)\]/g)].map(match => match[1])];
        let node = out;
        path.slice(0, -1).forEach(part => { node = node[part] ??= {}; });
        node[path.at(-1)] = value;
    }
    return out;
}

const list = value => (value === undefined ? [] : Object.values(value));

export class FakeMatomo {
    constructor({ matomoUrl, idSite, idContainer }) {
        Object.assign(this, { idSite, idContainer, nextId: 1, calls: [], hooks: {}, releases: {}, versions: [] });
        const id = () => this.nextId++;
        const trigger = id();
        this.draft = {
            id: id(),
            tags: [{
                idtag: id(), type: 'Matomo', name: 'Page view', description: '', status: 'active',
                parameters: { matomoConfig: '{{Matomo Configuration}}', trackingType: 'pageview', documentTitle: '', customUrl: '' },
                fire_trigger_ids: [trigger], block_trigger_ids: [], fire_limit: 'unlimited', priority: 999, fire_delay: 150, start_date: null, end_date: null
            }],
            triggers: [{ idtrigger: trigger, type: 'PageView', name: 'Pageview', description: '', parameters: [], conditions: [] }],
            variables: [{
                idvariable: id(), type: 'MatomoConfiguration', name: 'Matomo Configuration', description: '',
                parameters: { matomoUrl, idSite: String(idSite), disableCookies: false, enableHeartBeatTimer: false, jsEndpoint: 'matomo.js', customRequestProcessing: '' },
                lookup_table: [], default_value: ''
            }]
        };
        this.release('live', this.createVersion('0.1'));
        this.calls = [];
    }

    createVersion(name, description = '') {
        const id = this.nextId++;
        const map = {};
        const copy = structuredClone(this.draft);
        for (const trigger of copy.triggers) { map[trigger.idtrigger] = this.nextId; trigger.idtrigger = this.nextId++; }
        for (const tag of copy.tags) {
            tag.idtag = this.nextId++;
            tag.fire_trigger_ids = tag.fire_trigger_ids.map(old => map[old]);
            tag.block_trigger_ids = tag.block_trigger_ids.map(old => map[old]);
        }
        this.versions.push({ ...copy, id, name, description });
        return id;
    }

    release(environment, id) { this.releases[environment] = id; }

    content(id) {
        const found = [this.draft, ...this.versions].find(version => String(version.id) === String(id));
        if (!found) throw new Error('The version does not exist');
        return found;
    }

    writes() { return this.calls.filter(call => !/\.(get|export)/.test(call.method)); }

    parameters(kind, type, given = {}) {
        const known = TYPES[kind][type];
        if (!known) throw new Error(`Invalid type ${type}`);
        const out = {};
        for (const name of known) {
            if (given[name] === undefined) continue;
            out[name] = ['disableCookies', 'enableHeartBeatTimer'].includes(name) ? Boolean(Number(given[name])) : given[name];
        }
        return out;
    }

    item(kind, p, type) {
        const base = { type, name: p.name, description: p.description ?? '', parameters: this.parameters(kind, type, p.parameters) };
        if (kind === 'tag') {
            return {
                ...base, status: 'active', fire_trigger_ids: list(p.fireTriggerIds).map(Number), block_trigger_ids: list(p.blockTriggerIds).map(Number),
                fire_limit: p.fireLimit ?? 'unlimited', fire_delay: Number(p.fireDelay ?? 0), priority: Number(p.priority ?? 999),
                start_date: p.startDate ?? null, end_date: p.endDate ?? null
            };
        }
        if (kind === 'trigger') return { ...base, conditions: list(p.conditions) };
        return { ...base, default_value: p.defaultValue ?? '', lookup_table: list(p.lookupTable) };
    }

    handle(method, p) {
        const action = method.split('.')[1];
        const write = action.match(/^(add|update)Container(Tag|Trigger|Variable)$/);
        if (write) {
            const kind = write[2].toLowerCase();
            const version = this.content(p.idContainerVersion);
            const items = version[`${kind}s`];
            const idKey = `id${kind}`;
            if (write[1] === 'add') {
                if (items.some(item => item.name === p.name)) throw new Error('This name is already in use');
                const id = this.nextId++;
                items.push({ [idKey]: id, ...this.item(kind, p, p.type) });
                return { value: id };
            }
            const index = items.findIndex(item => String(item[idKey]) === p[`id${write[2]}`]);
            items[index] = { [idKey]: items[index][idKey], ...this.item(kind, p, items[index].type) };
            return { result: 'success', message: 'ok' };
        }
        switch (action) {
            case 'getContainer': return this.container();
            case 'getContainers': return [this.container()];
            case 'exportContainerVersion': {
                const { tags, triggers, variables } = this.content(p.idContainerVersion ?? this.draft.id);
                return { idcontainer: this.idContainer, idsite: this.idSite, context: 'web', ignoreGtmDataLayer: 0, ...structuredClone({ tags, triggers, variables }) };
            }
            case 'getAvailableTagTypesInContext': return this.types('tag');
            case 'getAvailableTriggerTypesInContext': return this.types('trigger');
            case 'getAvailableVariableTypesInContext': return this.types('variable');
            case 'getAvailableEnvironmentsWithPublishCapability': return [{ id: 'live', name: 'Live' }, { id: 'staging', name: 'Staging' }];
            case 'createContainerVersion': return { value: this.createVersion(p.name, p.description) };
            case 'publishContainerVersion': this.release(p.environment, Number(p.idContainerVersion)); return { value: this.nextId++ };
            case 'importContainerVersion': {
                const imported = JSON.parse(p.exportedContainerVersion);
                if (p.backupName) this.createVersion(p.backupName);
                const map = {};
                this.draft.variables = imported.variables.map(item => ({ ...item, idvariable: this.nextId++, parameters: this.parameters('variable', item.type, item.parameters) }));
                this.draft.triggers = imported.triggers.map(item => { map[item.idtrigger] = this.nextId; return { ...item, idtrigger: this.nextId++ }; });
                this.draft.tags = imported.tags.map(item => ({ ...item, idtag: this.nextId++, fire_trigger_ids: item.fire_trigger_ids.map(old => map[old]), block_trigger_ids: item.block_trigger_ids.map(old => map[old]) }));
                return { result: 'success', message: 'ok' };
            }
            case 'getBulkRequest': return Object.values(p.urls).map(url => ({ ran: parsePhp(url).method }));
            default: return { ran: method };
        }
    }

    types(kind) {
        return [{ name: 'All', types: Object.keys(TYPES[kind]).map(id => ({ id, isCustomTemplate: CUSTOM.includes(id) })) }];
    }

    container() {
        const nameOf = id => this.versions.find(version => version.id === id)?.name;
        return {
            idcontainer: this.idContainer, idsite: this.idSite, context: 'web', name: 'Container', description: '',
            draft: { idcontainerversion: this.draft.id },
            versions: this.versions.map(({ id, name, description }) => ({ idcontainerversion: id, name, description })),
            releases: Object.entries(this.releases).map(([environment, id]) => ({ environment, idcontainerversion: id, version_name: nameOf(id), release_login: 'someone' }))
        };
    }

    // hooks[action] = 'lose' (do it, never answer), 'drop' (never do it, never
    // answer) or a function run before the call.
    async start(tls) {
        const answerRequest = (request, response) => {
            let text = '';
            request.on('data', chunk => { text += chunk; });
            request.on('end', () => {
                const p = parsePhp(text);
                this.calls.push({ method: p.method, params: p });
                const hook = this.hooks[p.method.split('.')[1]];
                if (hook === 'drop') return;
                if (typeof hook === 'function') hook();
                let answer;
                try { answer = this.handle(p.method, p); } catch (error) { answer = { result: 'error', message: error.message }; }
                if (hook === 'lose') return;
                response.end(JSON.stringify(answer));
            });
        };
        this.server = tls ? https.createServer(tls, answerRequest) : http.createServer(answerRequest);
        await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.url = `${tls ? 'https' : 'http'}://127.0.0.1:${this.server.address().port}`;
        return this;
    }

    stop() { this.server.closeAllConnections(); this.server.close(); }
}
