/**
 * extensions/file/logic/workflowLogic.js
 *
 * Pure workflow schema, strict allowlist validation, built-in starter recipes,
 * file-type matching, and step-chaining planner for Nomon File.
 * Zero GI/Shell/UI/service imports, zero arbitrary shell commands.
 */

import {
    classifyFiles,
    hasImageMagick,
    hasLibreOffice,
} from './toolCapabilities.js';
import {extractFileMetadata} from './uriParser.js';

export const MAX_CUSTOM_WORKFLOWS = 20;
export const MAX_WORKFLOW_STEPS = 10;
export const MAX_WORKFLOW_NAME_LENGTH = 64;
export const MAX_WORKFLOWS_JSON_BYTES = 65536;

export const ALLOWED_FILE_KINDS = Object.freeze([
    'image',
    'pdf',
    'document',
    'media',
    'video',
    'audio',
    'archive',
    'mixed',
    'other',
]);

const ALLOWED_FILE_KIND_SET = new Set(ALLOWED_FILE_KINDS);

const ALLOWED_WORKFLOW_FIELDS = new Set([
    'id',
    'name',
    'steps',
    'fileKinds',
    'enabled',
]);

const SIDE_EFFECT_STEP_IDS = new Set([
    'copy-path',
    'send-to-shelf',
]);

const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const UNSAFE_TEXT_RE = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;

export const ALLOWED_WORKFLOW_STEPS = Object.freeze([
    Object.freeze({
        id: 'strip-metadata',
        label: 'Strip Metadata',
        description: 'Remove hidden metadata with mat2, exiftool, qpdf, or ffmpeg',
        supportedKinds: Object.freeze(['image', 'pdf', 'document', 'media', 'video', 'audio', 'other']),
        sideEffect: false,
    }),
    Object.freeze({
        id: 'resize-image',
        label: 'Resize Image',
        description: 'Resize and optimize images using the configured image preset',
        supportedKinds: Object.freeze(['image']),
        sideEffect: false,
    }),
    Object.freeze({
        id: 'convert-webp',
        label: 'Convert to WebP',
        description: 'Convert images to WebP format',
        supportedKinds: Object.freeze(['image']),
        sideEffect: false,
    }),
    Object.freeze({
        id: 'convert-pdf',
        label: 'Convert to PDF',
        description: 'Convert images or documents to PDF format',
        supportedKinds: Object.freeze(['image', 'document']),
        sideEffect: false,
    }),
    Object.freeze({
        id: 'compress-pdf',
        label: 'Compress PDF',
        description: 'Compress PDF documents using the configured PDF preset',
        supportedKinds: Object.freeze(['pdf']),
        sideEffect: false,
    }),
    Object.freeze({
        id: 'compress-video',
        label: 'Compress Video',
        description: 'Compress video files using the configured video preset',
        supportedKinds: Object.freeze(['video']),
        sideEffect: false,
    }),
    Object.freeze({
        id: 'create-zip',
        label: 'Create ZIP',
        description: 'Bundle resulting files into a .zip archive',
        supportedKinds: ALLOWED_FILE_KINDS,
        sideEffect: false,
    }),
    Object.freeze({
        id: 'copy-path',
        label: 'Copy Path',
        description: 'Copy final output file path(s) to the clipboard',
        supportedKinds: ALLOWED_FILE_KINDS,
        sideEffect: true,
    }),
    Object.freeze({
        id: 'send-to-shelf',
        label: 'Send to Shelf',
        description: 'Stage final output file(s) into Nomon Shelf',
        supportedKinds: ALLOWED_FILE_KINDS,
        sideEffect: true,
    }),
]);

export const ALLOWED_WORKFLOW_STEP_IDS = Object.freeze(
    ALLOWED_WORKFLOW_STEPS.map(step => step.id)
);

const STEP_BY_ID = new Map(ALLOWED_WORKFLOW_STEPS.map(step => [step.id, step]));

export const BUILTIN_WORKFLOWS = Object.freeze([
    Object.freeze({
        id: 'prepare-for-web',
        name: 'Prepare for Web',
        steps: Object.freeze(['strip-metadata', 'resize-image', 'convert-webp']),
        fileKinds: Object.freeze(['image']),
        enabled: true,
        builtin: true,
    }),
    Object.freeze({
        id: 'safe-share-pdf',
        name: 'Safe Share PDF',
        steps: Object.freeze(['strip-metadata', 'compress-pdf']),
        fileKinds: Object.freeze(['pdf']),
        enabled: true,
        builtin: true,
    }),
    Object.freeze({
        id: 'quick-archive',
        name: 'Quick Archive',
        steps: Object.freeze(['strip-metadata', 'create-zip']),
        fileKinds: Object.freeze(['image', 'pdf', 'document', 'media', 'video', 'audio', 'other']),
        enabled: true,
        builtin: true,
    }),
]);

/**
 * Checks whether a step ID is in the strict built-in allowlist.
 *
 * @param {unknown} stepId
 * @returns {boolean}
 */
export function isAllowedWorkflowStep(stepId) {
    return typeof stepId === 'string' && STEP_BY_ID.has(stepId);
}

/**
 * Derives the effective output kind after running a single step on `currentKind`.
 *
 * @param {string} currentKind
 * @param {string} stepId
 * @returns {string}
 */
function nextKindAfterStep(currentKind, stepId) {
    switch (stepId) {
    case 'convert-webp':
        return 'image';
    case 'convert-pdf':
        return 'pdf';
    case 'create-zip':
        return 'archive';
    default:
        return currentKind;
    }
}

/**
 * Derives the output file extension after running a single step on `currentExt`.
 *
 * @param {string} currentExt
 * @param {string} stepId
 * @returns {string}
 */
function nextExtAfterStep(currentExt, stepId) {
    switch (stepId) {
    case 'convert-webp':
        return 'webp';
    case 'convert-pdf':
        return 'pdf';
    case 'compress-video':
        return 'mp4';
    case 'create-zip':
        return 'zip';
    default:
        return currentExt;
    }
}

/**
 * Validates a single workflow definition against the strict schema and step
 * allowlist. Rejects any unknown field, shell command string, or unknown step ID.
 *
 * @param {unknown} raw
 * @returns {{ok: boolean, workflow: object|null, reason: string|null}}
 */
export function validateWorkflow(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return {ok: false, workflow: null, reason: 'Workflow must be a plain object.'};

    for (const key of Object.keys(raw)) {
        if (!ALLOWED_WORKFLOW_FIELDS.has(key))
            return {ok: false, workflow: null, reason: `Disallowed workflow field: ${key}`};
    }

    if (typeof raw.id !== 'string' || !WORKFLOW_ID_RE.test(raw.id.trim()))
        return {ok: false, workflow: null, reason: 'Workflow id must be a safe alphanumeric slug.'};
    const id = raw.id.trim();

    if (typeof raw.name !== 'string')
        return {ok: false, workflow: null, reason: 'Workflow name must be a string.'};
    const name = raw.name.trim();
    if (!name || name.length > MAX_WORKFLOW_NAME_LENGTH || UNSAFE_TEXT_RE.test(name))
        return {ok: false, workflow: null, reason: 'Workflow name is invalid or too long.'};

    if (!Array.isArray(raw.steps) || raw.steps.length === 0)
        return {ok: false, workflow: null, reason: 'Workflow must include at least one step.'};
    if (raw.steps.length > MAX_WORKFLOW_STEPS)
        return {ok: false, workflow: null, reason: `Workflow cannot exceed ${MAX_WORKFLOW_STEPS} steps.`};

    const steps = [];
    for (const stepId of raw.steps) {
        if (!isAllowedWorkflowStep(stepId))
            return {ok: false, workflow: null, reason: `Disallowed or unknown workflow step: ${String(stepId)}`};
        steps.push(stepId);
    }

    let fileKinds = null;
    if (raw.fileKinds !== undefined) {
        if (!Array.isArray(raw.fileKinds) || raw.fileKinds.length === 0)
            return {ok: false, workflow: null, reason: 'Workflow fileKinds must be a non-empty array when specified.'};
        const seen = new Set();
        const cleanedKinds = [];
        for (const kind of raw.fileKinds) {
            if (typeof kind !== 'string' || !ALLOWED_FILE_KIND_SET.has(kind))
                return {ok: false, workflow: null, reason: `Unsupported workflow file kind: ${String(kind)}`};
            if (!seen.has(kind)) {
                seen.add(kind);
                cleanedKinds.push(kind);
            }
        }
        fileKinds = cleanedKinds;
    } else {
        fileKinds = inferWorkflowFileKinds(steps);
    }

    if (fileKinds.length === 0)
        return {ok: false, workflow: null, reason: 'Workflow steps have no compatible file type.'};

    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
        return {ok: false, workflow: null, reason: 'Workflow enabled field must be a boolean.'};

    return {
        ok: true,
        workflow: {
            id,
            name,
            steps,
            fileKinds,
            enabled: raw.enabled !== false,
            builtin: false,
        },
        reason: null,
    };
}

/**
 * Infers the compatible initial file kinds for a step chain by simulating
 * kind transitions across the step sequence.
 *
 * @param {string[]} steps
 * @returns {string[]}
 */
export function inferWorkflowFileKinds(steps) {
    if (!Array.isArray(steps) || steps.length === 0)
        return [];

    return ALLOWED_FILE_KINDS.filter(initialKind => {
        if (initialKind === 'mixed' && steps.some(s => !STEP_BY_ID.get(s)?.supportedKinds.includes('mixed')))
            return false;
        let currentKind = initialKind;
        for (const stepId of steps) {
            const def = STEP_BY_ID.get(stepId);
            if (!def || !def.supportedKinds.includes(currentKind))
                return false;
            currentKind = nextKindAfterStep(currentKind, stepId);
        }
        return true;
    });
}

/**
 * Parses and strictly validates the `custom-workflows-json` GSettings string.
 * Rejects any unsafe/unknown workflow entry while collecting errors cleanly.
 *
 * @param {unknown} rawJson
 * @returns {{ok: boolean, workflows: Array<object>, errors: string[]}}
 */
export function parseCustomWorkflowsJson(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return {ok: true, workflows: [], errors: []};

    if (rawJson.length > MAX_WORKFLOWS_JSON_BYTES) {
        return {
            ok: false,
            workflows: [],
            errors: ['Custom workflows JSON exceeds maximum allowed size.'],
        };
    }

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return {
            ok: false,
            workflows: [],
            errors: ['Custom workflows JSON is malformed.'],
        };
    }

    if (!Array.isArray(parsed)) {
        return {
            ok: false,
            workflows: [],
            errors: ['Custom workflows JSON must be an array.'],
        };
    }

    const workflows = [];
    const errors = [];
    const seenIds = new Set(BUILTIN_WORKFLOWS.map(w => w.id));

    for (let i = 0; i < parsed.length; i++) {
        if (workflows.length >= MAX_CUSTOM_WORKFLOWS) {
            errors.push(`Maximum of ${MAX_CUSTOM_WORKFLOWS} custom workflows exceeded.`);
            break;
        }
        const check = validateWorkflow(parsed[i]);
        if (!check.ok) {
            errors.push(`Workflow #${i + 1}: ${check.reason}`);
            continue;
        }
        if (seenIds.has(check.workflow.id)) {
            errors.push(`Workflow #${i + 1}: duplicate id "${check.workflow.id}".`);
            continue;
        }
        seenIds.add(check.workflow.id);
        workflows.push(check.workflow);
    }

    return {
        ok: errors.length === 0,
        workflows,
        errors,
    };
}

/**
 * Validates and serializes a list of custom workflows for GSettings storage.
 *
 * @param {Array<object>} workflows
 * @returns {{ok: boolean, json: string, errors: string[]}}
 */
export function serializeWorkflowsJson(workflows) {
    if (!Array.isArray(workflows))
        return {ok: false, json: '[]', errors: ['Workflows must be an array.']};

    const sanitized = [];
    const errors = [];
    const seenIds = new Set(BUILTIN_WORKFLOWS.map(w => w.id));

    for (let i = 0; i < workflows.length; i++) {
        if (sanitized.length >= MAX_CUSTOM_WORKFLOWS) {
            errors.push(`Maximum of ${MAX_CUSTOM_WORKFLOWS} custom workflows exceeded.`);
            break;
        }
        const raw = workflows[i];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            errors.push(`Workflow #${i + 1}: must be a plain object.`);
            continue;
        }
        const cleanedInput = {
            id: raw.id,
            name: raw.name,
            steps: raw.steps,
            ...(raw.fileKinds !== undefined ? {fileKinds: raw.fileKinds} : {}),
            ...(raw.enabled !== undefined ? {enabled: raw.enabled} : {}),
        };
        const check = validateWorkflow(cleanedInput);
        if (!check.ok) {
            errors.push(`Workflow #${i + 1}: ${check.reason}`);
            continue;
        }
        if (seenIds.has(check.workflow.id)) {
            errors.push(`Workflow #${i + 1}: duplicate id "${check.workflow.id}".`);
            continue;
        }
        seenIds.add(check.workflow.id);
        sanitized.push({
            id: check.workflow.id,
            name: check.workflow.name,
            steps: check.workflow.steps,
            fileKinds: check.workflow.fileKinds,
            enabled: check.workflow.enabled,
        });
    }

    if (errors.length > 0)
        return {ok: false, json: '[]', errors};

    const json = JSON.stringify(sanitized);
    if (json.length > MAX_WORKFLOWS_JSON_BYTES)
        return {ok: false, json: '[]', errors: ['Serialized workflows exceed size limit.']};

    return {ok: true, json, errors: []};
}

/**
 * Checks whether all transform steps in a workflow have the required local CLI
 * tool installed for the given initial file kind.
 *
 * @param {string[]} steps
 * @param {string} initialKind
 * @param {Record<string, boolean>} availableTools
 * @returns {{enabled: boolean, missingPackage: string|null}}
 */
function checkWorkflowToolAvailability(steps, initialKind, availableTools = {}) {
    const hasMagick = hasImageMagick(availableTools);
    const hasLo = hasLibreOffice(availableTools);
    const hasFfmpeg = Boolean(availableTools?.ffmpeg);
    const hasMat2 = Boolean(availableTools?.mat2);
    const hasExiftool = Boolean(availableTools?.exiftool);
    const hasQpdf = Boolean(availableTools?.qpdf);
    const hasGs = Boolean(availableTools?.gs);
    const hasZip = Boolean(availableTools?.zip);

    let currentKind = initialKind;
    for (const stepId of steps) {
        switch (stepId) {
        case 'strip-metadata': {
            const ok = hasMat2 ||
                (currentKind === 'image' && hasExiftool) ||
                (currentKind === 'pdf' && hasQpdf) ||
                ((currentKind === 'media' || currentKind === 'video' || currentKind === 'audio') && hasFfmpeg);
            if (!ok) {
                const hint = currentKind === 'image'
                    ? 'mat2 or exiftool'
                    : (currentKind === 'pdf' ? 'mat2 or qpdf' : (currentKind === 'video' || currentKind === 'audio' || currentKind === 'media' ? 'mat2 or ffmpeg' : 'mat2'));
                return {enabled: false, missingPackage: hint};
            }
            break;
        }
        case 'resize-image':
        case 'convert-webp':
            if (!hasMagick)
                return {enabled: false, missingPackage: 'imagemagick'};
            break;
        case 'convert-pdf':
            if (currentKind === 'document' && !hasLo)
                return {enabled: false, missingPackage: 'libreoffice'};
            // Images always have native GJS Cairo PDF fallback
            break;
        case 'compress-pdf':
            if (!hasGs && !hasQpdf)
                return {enabled: false, missingPackage: 'ghostscript or qpdf'};
            break;
        case 'compress-video':
            if (!hasFfmpeg)
                return {enabled: false, missingPackage: 'ffmpeg'};
            break;
        case 'create-zip':
            if (!hasZip)
                return {enabled: false, missingPackage: 'zip'};
            break;
        case 'copy-path':
        case 'send-to-shelf':
            break;
        default:
            return {enabled: false, missingPackage: 'unsupported step'};
        }
        currentKind = nextKindAfterStep(currentKind, stepId);
    }

    return {enabled: true, missingPackage: null};
}

/**
 * Checks whether a workflow is compatible with a classified file selection.
 *
 * @param {object} workflow
 * @param {string} fileKind
 * @returns {boolean}
 */
export function doesWorkflowMatchFileKind(workflow, fileKind) {
    if (!workflow || workflow.enabled === false || !fileKind || fileKind === 'empty')
        return false;
    if (!Array.isArray(workflow.fileKinds) || !workflow.fileKinds.includes(fileKind))
        return false;
    if (!Array.isArray(workflow.steps) || workflow.steps.length === 0)
        return false;

    let currentKind = fileKind;
    for (const stepId of workflow.steps) {
        const def = STEP_BY_ID.get(stepId);
        if (!def || !def.supportedKinds.includes(currentKind))
            return false;
        currentKind = nextKindAfterStep(currentKind, stepId);
    }
    return true;
}

/**
 * Returns all built-in and valid custom workflows matching the selected files,
 * formatted as radial menu sub-action descriptors.
 *
 * @param {string[]} filePaths
 * @param {string|Array<object>} [customWorkflows=[]]
 * @param {Record<string, boolean>} [availableTools={}]
 * @returns {Array<object>}
 */
export function getMatchingWorkflows(filePaths = [], customWorkflows = [], availableTools = {}) {
    const info = classifyFiles(filePaths);
    if (info.kind === 'empty')
        return [];

    let customList = [];
    if (typeof customWorkflows === 'string') {
        customList = parseCustomWorkflowsJson(customWorkflows).workflows;
    } else if (Array.isArray(customWorkflows)) {
        const seen = new Set(BUILTIN_WORKFLOWS.map(w => w.id));
        for (const item of customWorkflows) {
            const check = validateWorkflow(item);
            if (check.ok && !seen.has(check.workflow.id)) {
                seen.add(check.workflow.id);
                customList.push(check.workflow);
            }
        }
    }

    const candidates = [...BUILTIN_WORKFLOWS, ...customList];
    const matching = [];
    for (const workflow of candidates) {
        if (!doesWorkflowMatchFileKind(workflow, info.kind))
            continue;
        const availability = checkWorkflowToolAvailability(workflow.steps, info.kind, availableTools);
        matching.push({
            id: `workflow-${workflow.id}`,
            workflowId: workflow.id,
            label: workflow.name,
            action: 'workflow',
            steps: [...workflow.steps],
            builtin: Boolean(workflow.builtin),
            enabled: availability.enabled,
            missingPackage: availability.missingPackage,
        });
    }

    return matching;
}

/**
 * Builds the contextual radial menu `"Recipes"` slice when at least one
 * built-in or valid custom workflow matches the selected files, or returns `null`.
 *
 * @param {string[]} filePaths
 * @param {string|Array<object>} [customWorkflows=[]]
 * @param {Record<string, boolean>} [availableTools={}]
 * @returns {{id: string, label: string, iconName: string, enabled: boolean, missingPackage: string|null, directAction: null, subActions: Array<object>}|null}
 */
export function buildRecipesSlice(filePaths = [], customWorkflows = [], availableTools = {}) {
    const matching = getMatchingWorkflows(filePaths, customWorkflows, availableTools);
    if (matching.length === 0)
        return null;

    const enabled = matching.some(w => w.enabled);
    return {
        id: 'recipes',
        label: 'Recipes',
        iconName: 'applications-engineering-symbolic',
        enabled,
        missingPackage: enabled ? null : (matching[0]?.missingPackage ?? null),
        directAction: null,
        subActions: matching,
    };
}

/**
 * Maps an allowlisted workflow step ID to an explicit internal action descriptor.
 *
 * @param {string} stepId
 * @param {object} [presets]
 * @returns {object}
 */
function buildStepAction(stepId, {
    imageResizePreset = 'web',
    pdfCompressPreset = 'ebook',
    videoCompressPreset = '720p',
} = {}) {
    switch (stepId) {
    case 'strip-metadata':
        return {id: 'strip-metadata', action: 'strip-metadata', operationType: 'same-format'};
    case 'resize-image':
        return {
            id: `compress-${imageResizePreset}`,
            action: 'compress-image',
            preset: imageResizePreset,
            operationType: 'same-format',
        };
    case 'convert-webp':
        return {
            id: 'convert-webp',
            action: 'convert',
            targetExt: 'webp',
            operationType: 'convert',
        };
    case 'convert-pdf':
        return {
            id: 'convert-pdf',
            action: 'convert',
            targetExt: 'pdf',
            operationType: 'convert',
        };
    case 'compress-pdf':
        return {
            id: `compress-pdf-${pdfCompressPreset}`,
            action: 'compress-pdf',
            preset: pdfCompressPreset,
            operationType: 'same-format',
        };
    case 'compress-video':
        return {
            id: `compress-video-${videoCompressPreset}`,
            action: 'compress-video',
            preset: videoCompressPreset,
            targetExt: 'mp4',
            operationType: 'convert',
        };
    case 'create-zip':
        return {
            id: 'archive-zip',
            action: 'archive',
            targetExt: 'zip',
            operationType: 'archive',
        };
    case 'copy-path':
        return {id: 'copy-path', action: 'copy-path', operationType: 'side-effect'};
    case 'send-to-shelf':
        return {id: 'send-to-shelf', action: 'send-to-shelf', operationType: 'side-effect'};
    default:
        throw new Error(`Disallowed workflow step: ${String(stepId)}`);
    }
}

/**
 * Pure step-chaining planner converting a validated workflow and file selection
 * into an ordered execution plan. Never constructs shell commands.
 *
 * @param {object} workflow
 * @param {object} [options]
 * @param {string[]} [options.filePaths=[]]
 * @param {object} [options.presets={}]
 * @returns {{ok: boolean, steps: Array<object>, finalExt: string, reason: string|null}}
 */
export function planWorkflowSteps(workflow, {filePaths = [], presets = {}} = {}) {
    if (!workflow || !Array.isArray(workflow.steps) || workflow.steps.length === 0)
        return {ok: false, steps: [], finalExt: '', reason: 'Workflow has no steps.'};
    if (workflow.steps.length > MAX_WORKFLOW_STEPS)
        return {ok: false, steps: [], finalExt: '', reason: `Workflow exceeds ${MAX_WORKFLOW_STEPS} steps.`};

    for (const stepId of workflow.steps) {
        if (!isAllowedWorkflowStep(stepId))
            return {ok: false, steps: [], finalExt: '', reason: `Disallowed workflow step: ${String(stepId)}`};
    }

    const firstMeta = Array.isArray(filePaths) && filePaths.length > 0
        ? extractFileMetadata(filePaths[0])
        : {ext: ''};
    let currentExt = firstMeta.ext || '';
    const total = workflow.steps.length;
    const planned = [];

    for (let i = 0; i < total; i++) {
        const stepId = workflow.steps[i];
        const def = STEP_BY_ID.get(stepId);
        const inputExt = currentExt;
        const outputExt = nextExtAfterStep(currentExt, stepId);
        const isSideEffect = SIDE_EFFECT_STEP_IDS.has(stepId);
        planned.push({
            index: i,
            total,
            stepId,
            label: def.label,
            stepLabel: `Step ${i + 1}/${total}`,
            actionType: isSideEffect ? 'side-effect' : (stepId === 'create-zip' ? 'archive' : 'transform'),
            action: buildStepAction(stepId, presets),
            inputExt,
            outputExt,
            isSideEffect,
        });
        currentExt = outputExt;
    }

    return {
        ok: true,
        steps: planned,
        finalExt: currentExt,
        reason: null,
    };
}
