// Matomo Tag Manager tools: read, compare, edit the draft, copy, publish.
//
// Method names and parameters come from the TagManager plugin's API.php, as
// shipped with Matomo 5.14.2.

import { createHash } from 'node:crypto';

export const ACCESS_LEVELS = ['read', 'draft', 'publish'];

// Types that run code written by hand. Matomo flags them as custom templates;
// the list stays here too, so a missing flag does not let them through.
const CUSTOM_CODE_TYPES = ['CustomHtml', 'CustomJsFunction', 'CustomRequestProcessing'];

// Every other tag type loads a third party's script or sends data to it.
const ALLOWED_TAG_TYPES = ['Matomo'];

// Where the tracker is loaded from and where the visits go.
const CONFIG_TYPE = 'MatomoConfiguration';
const PROTECTED_CONFIG = [
    'matomoUrl', 'idSite', 'jsEndpoint', 'jsEndpointCustom', 'trackingEndpoint',
    'trackingEndpointCustom', 'setApiUrl', 'appendToTrackingUrl', 'customRequestProcessing'
];

const KINDS = {
    tag: { list: 'tags', id: 'idtag', add: 'addContainerTag', update: 'updateContainerTag', idParam: 'idTag' },
    trigger: { list: 'triggers', id: 'idtrigger', add: 'addContainerTrigger', update: 'updateContainerTrigger', idParam: 'idTrigger' },
    variable: { list: 'variables', id: 'idvariable', add: 'addContainerVariable', update: 'updateContainerVariable', idParam: 'idVariable' }
};

// Which arguments of matomo_tm_edit_draft belong to which kind.
const FIELDS_OF_KIND = {
    tag: ['fireTriggers', 'blockTriggers', 'fireLimit', 'fireDelay', 'priority', 'startDate', 'endDate'],
    trigger: ['conditions'],
    variable: ['defaultValue', 'lookupTable']
};

const CONTAINER_SETTINGS = ['context', 'ignoreGtmDataLayer', 'activelySyncGtmDataLayer', 'isTagFireLimitAllowedInPreviewMode'];

// ----------------------------------------------------------------------------
// Comparing
// ----------------------------------------------------------------------------

// Names come from the container. On a plain object an item called "__proto__"
// would vanish from the comparison, and from the checks made on it.
const emptyMap = () => Object.create(null);

// Drops empty values and turns the rest into text, so that a parameter that is
// missing and one that is '' compare equal, and so do 161 and "161".
function canonical(value) {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'boolean') return value ? '1' : '0';
    if (Array.isArray(value)) {
        const items = value.map(canonical).filter(item => item !== undefined);
        return items.length ? items : undefined;
    }
    if (typeof value === 'object') {
        const out = emptyMap();
        for (const key of Object.keys(value).sort()) {
            const inner = canonical(value[key]);
            if (inner !== undefined) out[key] = inner;
        }
        return Object.keys(out).length ? out : undefined;
    }
    return String(value);
}

// An export without ids and dates. Items are keyed by name, which Matomo keeps
// unique within a version, and tags name their triggers instead of using ids.
export function normalize(exported) {
    const triggerName = emptyMap();
    for (const trigger of exported.triggers || []) triggerName[trigger.idtrigger] = trigger.name;
    const names = ids => (ids || []).map(id => triggerName[id] || `unknown trigger ${id}`).sort();

    // Tags of equal priority fire in this order, so the order is content too.
    const tags = [...(exported.tags || [])].sort((a, b) => Number(a.priority ?? 999) - Number(b.priority ?? 999));

    const result = { settings: emptyMap(), tagOrder: tags.map(tag => tag.name), tag: emptyMap(), trigger: emptyMap(), variable: emptyMap() };
    for (const key of CONTAINER_SETTINGS) result.settings[key] = canonical(exported[key]);
    for (const tag of tags) {
        result.tag[tag.name] = canonical({
            type: tag.type,
            description: tag.description,
            status: tag.status || 'active',
            parameters: tag.parameters,
            fireTriggers: names(tag.fire_trigger_ids),
            blockTriggers: names(tag.block_trigger_ids),
            fireLimit: tag.fire_limit,
            fireDelay: tag.fire_delay,
            priority: tag.priority,
            startDate: tag.start_date,
            endDate: tag.end_date
        });
    }
    for (const trigger of exported.triggers || []) {
        result.trigger[trigger.name] = canonical({
            type: trigger.type,
            description: trigger.description,
            parameters: trigger.parameters,
            conditions: trigger.conditions
        });
    }
    for (const variable of exported.variables || []) {
        result.variable[variable.name] = canonical({
            type: variable.type,
            description: variable.description,
            parameters: variable.parameters,
            defaultValue: variable.default_value,
            lookupTable: variable.lookup_table
        });
    }
    return result;
}

function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

function changedFields(from, to) {
    const fields = emptyMap();
    const note = (path, a, b) => {
        if (!same(a, b)) fields[path] = { from: a ?? null, to: b ?? null };
    };
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
        if (key === 'parameters') {
            const a = from.parameters || {};
            const b = to.parameters || {};
            for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) note(`parameters.${name}`, a[name], b[name]);
        } else {
            note(key, from[key], to[key]);
        }
    }
    return fields;
}

export function diff(from, to) {
    const changes = { added: [], removed: [], changed: [] };
    for (const kind of Object.keys(KINDS)) {
        for (const [name, item] of Object.entries(to[kind])) {
            if (!Object.hasOwn(from[kind], name)) changes.added.push({ kind, name, item });
            else if (!same(from[kind][name], item)) {
                changes.changed.push({ kind, name, type: item.type, fields: changedFields(from[kind][name], item) });
            }
        }
        for (const [name, item] of Object.entries(from[kind])) {
            if (!Object.hasOwn(to[kind], name)) changes.removed.push({ kind, name, item });
        }
    }
    // The order of the tags that are on both sides; a new tag shows as added.
    const order = (side, other) => side.tagOrder.filter(name => Object.hasOwn(other.tag, name));
    const [before, after] = [order(from, to), order(to, from)];
    if (!same(before, after)) changes.tagOrder = { from: before, to: after };
    const settings = changedFields(from.settings, to.settings);
    if (Object.keys(settings).length) changes.containerSettings = settings;
    const identical = !changes.added.length && !changes.removed.length && !changes.changed.length && !changes.tagOrder;
    return { identical, ...changes };
}

const EMPTY = { settings: {}, tagOrder: [], tag: {}, trigger: {}, variable: {} };

function stringsIn(value) {
    if (typeof value === 'string') return [value];
    return value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : [];
}

// The variables that these texts use as {{name}}, and the ones those use in turn.
function variablesUsedBy(texts, content) {
    const used = new Set();
    let pending = texts;
    while (pending.length) {
        const found = Object.keys(content.variable).filter(name => {
            const reference = new RegExp(`\\{\\{\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'i');
            return !used.has(name) && pending.some(text => reference.test(text));
        });
        found.forEach(name => used.add(name));
        pending = found.flatMap(name => stringsIn(content.variable[name]));
    }
    return used;
}

// ----------------------------------------------------------------------------
// The tools
// ----------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {Function} options.call        (method, params) => result, on the main server
 * @param {Function} [options.callSource] the same, on the optional second server; only ever read
 * @param {string} [options.access]      read | draft | publish
 * @param {number[]} [options.sites]     sites that may be written
 * @param {string[]} [options.allowTypes] extra tag, trigger or variable types to accept
 */
export function createTagManager({ call, callSource, access = 'read', sites = [], allowTypes = [] }) {
    if (!ACCESS_LEVELS.includes(access)) {
        throw new Error(`MATOMO_TM_ACCESS must be one of ${ACCESS_LEVELS.join(', ')}`);
    }
    const level = ACCESS_LEVELS.indexOf(access);

    // --- Guards ---

    function assertMayWrite(needed, siteId) {
        if (level < ACCESS_LEVELS.indexOf(needed)) {
            throw new Error(`Refused: this needs MATOMO_TM_ACCESS=${needed}, and it is "${access}"`);
        }
        if (!sites.includes(Number(siteId))) {
            throw new Error(`Refused: site ${siteId} is not in MATOMO_TM_SITES`);
        }
    }

    function requireArgs(args, names) {
        for (const name of names) {
            if (args[name] === undefined || args[name] === null || args[name] === '') throw new Error(`${name} is required`);
        }
    }

    // The type ids Matomo itself flags as custom code, plugins included.
    async function customTypes(context) {
        const [tags, triggers, variables] = await Promise.all([
            call('TagManager.getAvailableTagTypesInContext', { idContext: context }),
            call('TagManager.getAvailableTriggerTypesInContext', { idContext: context }),
            call('TagManager.getAvailableVariableTypesInContext', { idContext: context })
        ]);
        const flagged = [tags, triggers, variables].flat()
            .flatMap(category => category.types || [])
            .filter(type => type.isCustomTemplate)
            .map(type => type.id);
        return new Set([...CUSTOM_CODE_TYPES, ...flagged]);
    }

    function refusedType(kind, type, custom) {
        if (allowTypes.includes(type)) return null;
        if (custom.has(type)) return 'runs custom code';
        return kind === 'tag' && !ALLOWED_TAG_TYPES.includes(type) ? 'loads a third-party script' : null;
    }

    // One policy for editing, copying and publishing: what may be added or
    // changed. Removing is allowed, and shown, unless something protected uses it.
    async function assertAllowed(changes, before, after, context, { firstRelease = false } = {}) {
        const touched = [
            ...changes.added.map(entry => ({ ...entry, type: entry.item.type, isNew: true })),
            ...changes.changed
        ];
        if (!touched.length && !changes.removed.length) return;
        const custom = await customTypes(context);
        const problems = [];
        for (const { kind, name, type, fields, isNew } of touched) {
            const label = `${kind} "${name}" (${type})`;
            const refused = refusedType(kind, type, custom);
            if (refused) problems.push(`${label} ${refused}`);
            if (kind === 'tag' && fields && fields['parameters.matomoConfig']) {
                problems.push(`${label} would use another tracker configuration`);
            }
            if (type === CONFIG_TYPE) {
                if (isNew && !firstRelease) problems.push(`${label} is a new tracker configuration`);
                for (const parameter of PROTECTED_CONFIG) {
                    if (fields && fields[`parameters.${parameter}`]) {
                        problems.push(`${label} changes ${parameter}, which decides where the tracker loads from or where the visits go`);
                    }
                }
            }
        }
        // Changing a variable changes everything that uses it. So the ones behind
        // the tracker address, or inside custom code, are as protected as those.
        const touchedVariables = [...touched, ...changes.removed].filter(entry => entry.kind === 'variable').map(entry => entry.name);
        for (const content of firstRelease ? [] : [before, after]) {
            const address = Object.values(content.variable)
                .filter(item => item.type === CONFIG_TYPE)
                .flatMap(item => PROTECTED_CONFIG.flatMap(parameter => stringsIn(item.parameters?.[parameter])));
            const code = Object.keys(KINDS)
                .flatMap(kind => Object.values(content[kind]).filter(item => refusedType(kind, item.type, custom)))
                .flatMap(stringsIn);
            const byAddress = variablesUsedBy(address, content);
            const byCode = variablesUsedBy(code, content);
            for (const name of touchedVariables) {
                if (byAddress.has(name)) problems.push(`variable "${name}" is part of the tracker address or site`);
                if (byCode.has(name)) problems.push(`variable "${name}" is used by custom code or a third-party tag`);
            }
        }
        if (problems.length) {
            throw new Error(`Refused: ${[...new Set(problems)].join('; ')}. Do this in Matomo's own interface.`);
        }
    }

    // --- Reading ---

    function readerFor(server) {
        if (!server || server === 'main') return call;
        if (server !== 'source') throw new Error('server must be "main" or "source"');
        if (!callSource) throw new Error('The source server is not configured: set MATOMO_SOURCE_HOST and MATOMO_SOURCE_TOKEN_AUTH');
        return callSource;
    }

    function releaseOf(container, environment) {
        return (container.releases || []).find(release => release.environment === environment);
    }

    // version: "draft", an environment ("live"), a version name or a version id.
    function resolveVersion(container, version) {
        const wanted = String(version);
        const draftId = container.draft?.idcontainerversion;
        if (wanted === 'draft') {
            if (!draftId) throw new Error('This container has no draft');
            return { id: draftId, label: 'draft', isDraft: true };
        }
        const release = releaseOf(container, wanted);
        // Matomo's preview release is the draft itself. Published as it is, every
        // later edit of the draft would go live.
        if (String(release?.idcontainerversion) === String(draftId)) return { id: draftId, label: 'draft', isDraft: true };
        if (release) return { id: release.idcontainerversion, label: `${release.version_name} (${wanted})` };
        if (wanted === 'live') throw new Error('This container has no live version');
        const versions = container.versions || [];
        const found = versions.find(entry => entry.name === wanted) ||
            versions.find(entry => String(entry.idcontainerversion) === wanted);
        if (!found) throw new Error(`Version "${wanted}" not found. Versions: ${versions.map(entry => entry.name).join(', ') || 'none'}`);
        return { id: found.idcontainerversion, label: found.name };
    }

    // Editing such a draft would change what is published.
    function assertDraftNotPublished(container, draft) {
        const release = (container.releases || []).find(entry => entry.environment !== 'preview' && String(entry.idcontainerversion) === String(draft.id));
        if (release) throw new Error(`Refused: the draft itself is published to ${release.environment}, so editing it would change that`);
    }

    async function readContainer(reader, siteId, containerId) {
        const container = await reader('TagManager.getContainer', { idSite: siteId, idContainer: containerId });
        if (!container || !container.idcontainer) throw new Error(`Container ${containerId} not found in site ${siteId}`);
        return container;
    }

    async function readVersion(reader, siteId, containerId, versionId) {
        const exported = await reader('TagManager.exportContainerVersion', {
            idSite: siteId, idContainer: containerId, idContainerVersion: versionId
        });
        return { exported, content: normalize(exported) };
    }

    async function readSide({ server, siteId, containerId, version }) {
        const reader = readerFor(server);
        const container = await readContainer(reader, siteId, containerId);
        const resolved = resolveVersion(container, version || 'live');
        const { exported, content } = await readVersion(reader, siteId, containerId, resolved.id);
        return { container, resolved, exported, content };
    }

    // A write is judged by what Matomo holds afterwards, not by its answer.
    async function writeOnce(method, params) {
        try {
            return { answer: await call(method, params) };
        } catch (error) {
            return { error };
        }
    }

    const reason = error => (error.refusedByMatomo ? error.message : `${error.message} (the outcome was unknown, so the state was read back)`);

    // --- Handlers ---

    async function listContainers(args) {
        requireArgs(args, ['siteId']);
        const containers = await readerFor(args.server)('TagManager.getContainers', { idSite: args.siteId });
        return containers.map(container => ({
            containerId: container.idcontainer,
            name: container.name,
            description: container.description || undefined,
            context: container.context,
            published: Object.fromEntries((container.releases || []).map(release => [
                release.environment,
                { version: release.version_name, on: release.release_date, by: release.release_login }
            ])),
            versions: (container.versions || []).map(version => ({
                id: version.idcontainerversion,
                name: version.name,
                description: version.description || undefined,
                created: version.created_date
            }))
        }));
    }

    async function show(args) {
        requireArgs(args, ['siteId', 'containerId']);
        const reader = readerFor(args.server);
        const container = await readContainer(reader, args.siteId, args.containerId);
        const resolved = resolveVersion(container, args.version || 'draft');
        const { content } = await readVersion(reader, args.siteId, args.containerId, resolved.id);
        const live = releaseOf(container, 'live');
        let sinceLive = 'nothing is live yet';
        if (live) {
            sinceLive = String(live.idcontainerversion) === String(resolved.id)
                ? 'this is the live version'
                : diff((await readVersion(reader, args.siteId, args.containerId, live.idcontainerversion)).content, content);
        }
        return {
            containerId: args.containerId,
            version: resolved.label,
            live: live ? live.version_name : null,
            tags: content.tag,
            triggers: content.trigger,
            variables: content.variable,
            changesFromLive: sinceLive
        };
    }

    async function compare(args) {
        requireArgs(args, ['from', 'to']);
        for (const side of ['from', 'to']) requireArgs(args[side], ['siteId', 'containerId']);
        const [from, to] = await Promise.all([readSide(args.from), readSide(args.to)]);
        return {
            from: { containerId: args.from.containerId, version: from.resolved.label },
            to: { containerId: args.to.containerId, version: to.resolved.label },
            differences: diff(from.content, to.content)
        };
    }

    async function editDraft(args) {
        requireArgs(args, ['siteId', 'containerId', 'action', 'kind', 'name']);
        assertMayWrite('draft', args.siteId);
        const spec = KINDS[args.kind];
        if (!spec) throw new Error('kind must be tag, trigger or variable');
        if (!['add', 'update'].includes(args.action)) throw new Error('action must be add or update');
        for (const [kind, fields] of Object.entries(FIELDS_OF_KIND)) {
            for (const field of fields) {
                if (kind !== args.kind && args[field] !== undefined) throw new Error(`${field} belongs to a ${kind}, not to a ${args.kind}`);
            }
        }

        const { siteId, containerId } = args;
        const container = await readContainer(call, siteId, containerId);
        const draft = resolveVersion(container, 'draft');
        assertDraftNotPublished(container, draft);
        const before = await readVersion(call, siteId, containerId, draft.id);
        const existing = before.exported[spec.list].find(item => item.name === args.name);

        if (args.action === 'add' && existing) throw new Error(`The draft already has a ${args.kind} named "${args.name}": use action "update"`);
        if (args.action === 'update' && !existing) {
            const known = before.exported[spec.list].map(item => item.name).join(', ') || 'none';
            throw new Error(`The draft has no ${args.kind} named "${args.name}". It has: ${known}`);
        }
        if (args.action === 'add') requireArgs(args, ['type']);
        if (args.action === 'update' && args.type && args.type !== existing.type) {
            throw new Error(`The type of an existing ${args.kind} cannot change (it is ${existing.type})`);
        }
        if (args.action === 'add' && args.newName) throw new Error('newName is only for action "update"');

        const triggerIds = (names, current) => {
            if (names === undefined) return current || [];
            return names.map(name => {
                const trigger = before.exported.triggers.find(item => item.name === name);
                if (!trigger) throw new Error(`The draft has no trigger named "${name}"`);
                return trigger.idtrigger;
            });
        };

        // An update replaces the whole item, so every field is sent: the ones
        // given, and the current value of the others.
        const now = existing || {};
        const next = {
            ...now,
            type: existing ? existing.type : args.type,
            name: args.newName || args.name,
            description: args.description ?? now.description ?? '',
            parameters: { ...(now.parameters || {}), ...(args.parameters || {}) }
        };
        if (args.kind === 'tag') {
            next.fire_trigger_ids = triggerIds(args.fireTriggers, now.fire_trigger_ids);
            next.block_trigger_ids = triggerIds(args.blockTriggers, now.block_trigger_ids);
            if (!next.fire_trigger_ids.length) throw new Error('A tag needs at least one trigger in fireTriggers');
            next.fire_limit = args.fireLimit ?? now.fire_limit ?? 'unlimited';
            next.fire_delay = args.fireDelay ?? now.fire_delay ?? 0;
            next.priority = args.priority ?? now.priority ?? 999;
            next.start_date = args.startDate ?? now.start_date ?? null;
            next.end_date = args.endDate ?? now.end_date ?? null;
        } else if (args.kind === 'trigger') {
            next.conditions = args.conditions ?? now.conditions ?? [];
        } else {
            next.default_value = args.defaultValue ?? now.default_value ?? '';
            next.lookup_table = args.lookupTable ?? now.lookup_table ?? [];
        }

        // What the draft should hold afterwards. The same content is checked
        // against the policy now and against Matomo after the write.
        const expected = normalize({
            ...before.exported,
            [spec.list]: existing
                ? before.exported[spec.list].map(item => (item === existing ? next : item))
                : [...before.exported[spec.list], next]
        });
        const planned = diff(before.content, expected);
        if (planned.identical) return { changed: false, note: 'The draft already has these values. Nothing was written.' };
        // A rename shows up as one item removed and one added: judge the item itself.
        const judged = existing && args.newName
            ? { added: [], removed: [], changed: [{ kind: args.kind, name: args.name, type: next.type, fields: changedFields(before.content[args.kind][args.name], expected[args.kind][next.name]) }] }
            : planned;
        await assertAllowed(judged, before.content, expected, container.context);

        const params = {
            idSite: siteId,
            idContainer: containerId,
            idContainerVersion: draft.id,
            name: next.name,
            description: next.description,
            parameters: next.parameters
        };
        if (existing) params[spec.idParam] = existing[spec.id];
        else params.type = next.type;
        if (args.kind === 'tag') {
            Object.assign(params, {
                fireTriggerIds: next.fire_trigger_ids,
                blockTriggerIds: next.block_trigger_ids,
                fireLimit: next.fire_limit,
                fireDelay: next.fire_delay,
                priority: next.priority,
                startDate: next.start_date,
                endDate: next.end_date
            });
        } else if (args.kind === 'trigger') {
            params.conditions = next.conditions;
        } else {
            params.defaultValue = next.default_value;
            params.lookupTable = next.lookup_table;
        }

        const { error } = await writeOnce(`TagManager.${existing ? spec.update : spec.add}`, params);
        const after = await readVersion(call, siteId, containerId, draft.id);
        const done = diff(before.content, after.content);
        if (error && done.identical) throw new Error(`Nothing was written. ${reason(error)}`);

        const wanted = expected[args.kind][next.name];
        const stored = after.content[args.kind][next.name] || {};
        const notAsAsked = changedFields(wanted, stored);
        // Matomo fills parameters that were not sent; only what was asked counts.
        for (const [path, values] of Object.entries(notAsAsked)) {
            if (path.startsWith('parameters.') && values.from === null && !Object.hasOwn(args.parameters || {}, path.slice('parameters.'.length))) {
                delete notAsAsked[path];
            }
        }
        return {
            changed: true,
            draftOnly: 'Nothing was published.',
            changes: done,
            ...(error ? { warning: reason(error) } : {}),
            ...(Object.keys(notAsAsked).length ? { notStoredAsAsked: notAsAsked } : {})
        };
    }

    async function copyToDraft(args) {
        requireArgs(args, ['from', 'to']);
        requireArgs(args.from, ['siteId', 'containerId']);
        requireArgs(args.to, ['siteId', 'containerId']);
        if (args.to.server && args.to.server !== 'main') throw new Error('Refused: the source server is only read, never written');
        const { siteId, containerId } = args.to;
        assertMayWrite('draft', siteId);

        const source = await readSide(args.from);
        const container = await readContainer(call, siteId, containerId);
        const draft = resolveVersion(container, 'draft');
        assertDraftNotPublished(container, draft);
        const before = await readVersion(call, siteId, containerId, draft.id);

        if (source.exported.context !== container.context) {
            throw new Error(`The containers are for different contexts: ${source.exported.context} and ${container.context}`);
        }

        // The target keeps its own tracker address and site. Without this, a copy
        // from staging would send the visits of production to staging.
        const kept = {};
        const variables = source.exported.variables.map(variable => {
            if (variable.type !== CONFIG_TYPE) return variable;
            const own = before.exported.variables.find(item => item.type === CONFIG_TYPE && item.name === variable.name);
            if (!own) throw new Error(`Refused: the target draft has no Matomo Configuration named "${variable.name}", so its own address and site are unknown`);
            const parameters = { ...variable.parameters };
            for (const name of PROTECTED_CONFIG) {
                if (Object.hasOwn(own.parameters, name)) parameters[name] = own.parameters[name];
                else delete parameters[name];
            }
            kept[variable.name] = { matomoUrl: own.parameters.matomoUrl, idSite: own.parameters.idSite };
            return { ...variable, parameters };
        });
        const payload = {
            context: source.exported.context,
            tags: source.exported.tags,
            triggers: source.exported.triggers,
            variables
        };

        // An import does not touch the container's own settings.
        const expected = { ...normalize(payload), settings: before.content.settings };
        const planned = diff(before.content, expected);
        const settings = diff(before.content, source.content).containerSettings;
        const notes = {
            keptFromTarget: kept,
            ...(settings ? { containerSettingsNotCopied: settings } : {})
        };
        if (planned.identical) return { changed: false, note: 'The draft already has this configuration. Nothing was written.', ...notes };
        await assertAllowed(planned, before.content, expected, container.context);

        const backupName = `Backup ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`;
        const { error } = await writeOnce('TagManager.importContainerVersion', {
            exportedContainerVersion: JSON.stringify(payload),
            idSite: siteId,
            idContainer: containerId,
            backupName
        });
        const after = await readVersion(call, siteId, containerId, draft.id);
        const done = diff(before.content, after.content);
        if (error && done.identical) throw new Error(`Nothing was copied. ${reason(error)}`);
        const left = diff(expected, after.content);
        return {
            changed: true,
            draftOnly: 'Nothing was published.',
            backupVersion: backupName,
            changes: done,
            ...notes,
            ...(error ? { warning: reason(error) } : {}),
            ...(left.identical ? {} : { notStoredAsAsked: left })
        };
    }

    async function publish(args) {
        requireArgs(args, ['siteId', 'containerId']);
        assertMayWrite('publish', args.siteId);
        const { siteId, containerId } = args;
        const environment = args.environment || 'live';
        const allowed = Object.values(await call('TagManager.getAvailableEnvironmentsWithPublishCapability', { idSite: siteId }));
        if (!allowed.some(entry => entry.id === environment)) {
            throw new Error(`This token cannot publish to "${environment}". It can publish to: ${allowed.map(entry => entry.id).join(', ') || 'none'}`);
        }

        const container = await readContainer(call, siteId, containerId);
        const target = resolveVersion(container, args.version || 'draft');
        if (target.isDraft) {
            requireArgs(args, ['newVersionName']);
            if (args.newVersionName.length > 50) throw new Error('newVersionName can have at most 50 characters');
            if ((container.versions || []).some(version => version.name === args.newVersionName)) {
                throw new Error(`A version named "${args.newVersionName}" already exists`);
            }
        }
        const release = releaseOf(container, environment);
        const [next, current] = await Promise.all([
            readVersion(call, siteId, containerId, target.id),
            release ? readVersion(call, siteId, containerId, release.idcontainerversion) : { content: EMPTY }
        ]);
        const changes = diff(current.content, next.content);
        delete changes.containerSettings; // the same container on both sides
        if (release && changes.identical) {
            return { published: false, note: `"${target.label}" has the same content as what is on ${environment}. Nothing to publish.` };
        }
        await assertAllowed(changes, current.content, next.content, container.context, { firstRelease: !release });

        // The code stands for exactly these differences. It proves that they are
        // current, not that a person agreed: the client asks the person.
        const code = createHash('sha256').update(JSON.stringify([
            siteId, containerId, environment, target.id, target.isDraft ? args.newVersionName : null, args.newVersionDescription || null,
            release?.idcontainerversion ?? null, current.content, next.content
        ].map(value => (typeof value === 'number' ? String(value) : value)))).digest('hex').slice(0, 12);

        const summary = {
            containerId,
            environment,
            nowPublished: release ? release.version_name : null,
            toPublish: target.isDraft ? `draft, as version "${args.newVersionName}"` : target.label,
            changes
        };
        if (!args.confirmCode) {
            return {
                published: false,
                ...summary,
                confirmCode: code,
                next: 'Nothing was published. Show these changes to the person. Only after their explicit ok for this publication, call again with the same arguments and this confirmCode.'
            };
        }
        if (args.confirmCode !== code) {
            throw new Error('Refused: the draft, the published version or the arguments changed since this code was made. Call again without confirmCode to see the current changes.');
        }

        let versionId = target.id;
        if (target.isDraft) {
            const { answer, error } = await writeOnce('TagManager.createContainerVersion', {
                idSite: siteId, idContainer: containerId, name: args.newVersionName, description: args.newVersionDescription || ''
            });
            versionId = answer?.value;
            if (error) {
                const now = await readContainer(call, siteId, containerId);
                const made = (now.versions || []).find(version => version.name === args.newVersionName);
                throw new Error(made
                    ? `Nothing was published. The version "${args.newVersionName}" was created, but Matomo's answer was lost: publish that version. ${error.message}`
                    : `Nothing was published and no version was created. ${reason(error)}`);
            }
            // The draft may have changed between the check and the version.
            const created = await readVersion(call, siteId, containerId, versionId);
            if (!diff(next.content, created.content).identical) {
                throw new Error(`Nothing was published. The draft changed while the version "${args.newVersionName}" was being created, so that version does not have the confirmed content.`);
            }
        }

        const { error } = await writeOnce('TagManager.publishContainerVersion', {
            idSite: siteId, idContainer: containerId, idContainerVersion: versionId, environment
        });
        const nowReleased = releaseOf(await readContainer(call, siteId, containerId), environment);
        if (String(nowReleased?.idcontainerversion) !== String(versionId)) {
            throw new Error(`Not published: ${environment} still has ${nowReleased ? `"${nowReleased.version_name}"` : 'no version'}. ${error ? reason(error) : ''}`.trim());
        }
        return {
            published: true,
            ...summary,
            nowPublished: nowReleased.version_name,
            previousVersion: release ? release.version_name : null,
            ...(release ? { undo: `Publish version "${release.version_name}" again. The draft does not change with that.` } : {}),
            ...(error ? { warning: reason(error) } : {})
        };
    }

    // --- Definitions ---

    const siteId = { type: 'number', description: 'Site ID. Always required: the default site is not used here.' };
    const containerId = { type: 'string', description: 'Container ID, from matomo_tm_containers.' };
    const server = { type: 'string', enum: ['main', 'source'], description: 'Which Matomo to read: "main" (default) or the optional second server, "source".' };
    const version = fallback => ({
        type: 'string',
        description: `"draft", an environment such as "live", a version name or a version ID (default: ${fallback}).`
    });
    const side = (description, withServer = true) => ({
        type: 'object',
        description,
        properties: { siteId, containerId, version: version('live'), ...(withServer ? { server } : {}) },
        required: ['siteId', 'containerId']
    });

    const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

    const definitions = [
        {
            level: 'read',
            handler: listContainers,
            name: 'matomo_tm_containers',
            description: 'List the Tag Manager containers of a site: their versions, and which one is published in each environment.',
            inputSchema: { type: 'object', properties: { siteId, server }, required: ['siteId'] },
            annotations: READS
        },
        {
            level: 'read',
            handler: show,
            name: 'matomo_tm_show',
            description: 'Show the tags, triggers and variables of a Tag Manager container version (the draft by default), and its differences from the live version. Empty parameters are left out.',
            inputSchema: { type: 'object', properties: { siteId, containerId, version: version('draft'), server }, required: ['siteId', 'containerId'] },
            annotations: READS
        },
        {
            level: 'read',
            handler: compare,
            name: 'matomo_tm_compare',
            description: 'Compare two Tag Manager containers or versions, also across two Matomo servers. Items are matched by name.',
            inputSchema: { type: 'object', properties: { from: side('The first side.'), to: side('The second side.') }, required: ['from', 'to'] },
            annotations: READS
        },
        {
            level: 'draft',
            handler: editDraft,
            name: 'matomo_tm_edit_draft',
            description: 'Add or update one tag, trigger or variable in the draft of a Tag Manager container. Never publishes. On update, only the fields given change. Returns what changed, read back from Matomo. Refuses custom code, third-party tags and changes to the tracker address or site.',
            inputSchema: {
                type: 'object',
                properties: {
                    siteId,
                    containerId,
                    action: { type: 'string', enum: ['add', 'update'] },
                    kind: { type: 'string', enum: Object.keys(KINDS) },
                    name: { type: 'string', description: 'Name of the item. On update, its current name.' },
                    newName: { type: 'string', description: 'Update only: the new name.' },
                    type: { type: 'string', description: 'Add only: the template ID, e.g. "Matomo" (tag), "CustomEvent" (trigger), "DataLayer" (variable).' },
                    description: { type: 'string' },
                    parameters: { type: 'object', description: 'Template parameters to set, e.g. {"eventName": "my.event"}. On update, the others keep their value.' },
                    fireTriggers: { type: 'array', items: { type: 'string' }, description: 'Tag: names of the triggers that fire it.' },
                    blockTriggers: { type: 'array', items: { type: 'string' }, description: 'Tag: names of the triggers that block it.' },
                    fireLimit: { type: 'string', description: 'Tag: e.g. "unlimited", "once_page".' },
                    fireDelay: { type: 'number', description: 'Tag: delay in milliseconds.' },
                    priority: { type: 'number', description: 'Tag: lower runs earlier (default 999).' },
                    startDate: { type: 'string', description: 'Tag: UTC date and time.' },
                    endDate: { type: 'string', description: 'Tag: UTC date and time.' },
                    conditions: { type: 'array', items: { type: 'object' }, description: 'Trigger: [{"actual": "PageUrl", "comparison": "contains", "expected": "/search"}].' },
                    defaultValue: { type: 'string', description: 'Variable: value used when it has none.' },
                    lookupTable: { type: 'array', items: { type: 'object' }, description: 'Variable: [{"match_value": "a", "comparison": "equals", "out_value": "A"}].' }
                },
                required: ['siteId', 'containerId', 'action', 'kind', 'name']
            },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
        },
        {
            level: 'draft',
            handler: copyToDraft,
            name: 'matomo_tm_copy_to_draft',
            description: 'Replace the draft of a Tag Manager container with the configuration of another one, also from the source server. Never publishes. The target keeps its own tracker address and site, and its old draft is saved as a backup version.',
            inputSchema: {
                type: 'object',
                properties: { from: side('Where to copy from.'), to: { type: 'object', description: 'The container whose draft is replaced.', properties: { siteId, containerId }, required: ['siteId', 'containerId'] } },
                required: ['from', 'to']
            },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
        },
        {
            level: 'publish',
            handler: publish,
            name: 'matomo_tm_publish',
            description: 'Publish the draft or an older version (a rollback) of a Tag Manager container. This changes the code that runs on the website. Two calls: the first publishes nothing and returns the exact changes and a confirmCode; the second needs that code, and only after the person said ok to those changes.',
            inputSchema: {
                type: 'object',
                properties: {
                    siteId,
                    containerId,
                    version: version('draft'),
                    environment: { type: 'string', description: 'Where to publish (default: live).' },
                    newVersionName: { type: 'string', description: 'Required for the draft: the name of the version to create, at most 50 characters.' },
                    newVersionDescription: { type: 'string', description: 'What changed and why.' },
                    confirmCode: { type: 'string', description: 'The code of the first call.' }
                },
                required: ['siteId', 'containerId']
            },
            annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
            _meta: { 'anthropic/requiresUserInteraction': true }
        }
    ];

    const available = definitions.filter(definition => ACCESS_LEVELS.indexOf(definition.level) <= level);
    return {
        tools: available.map(({ level: _level, handler: _handler, ...tool }) => tool),
        handlers: Object.fromEntries(available.map(({ name, handler }) => [
            name,
            async args => ({ content: [{ type: 'text', text: JSON.stringify(await handler(args), null, 2) }] })
        ]))
    };
}
