import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import readline from 'node:readline';

import { scanCountyMaster } from './scan.js';

const API_BASE = String(
  process.env.COUNTY_MASTER_DRAFT_API_BASE ?? 'http://127.0.0.1:3000'
).replace(/\/+$/, '');
const SECRET = String(process.env.COUNTY_MASTER_DRAFT_SECRET ?? '').trim();

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
  };
};

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function result(id: JsonRpcId, value: unknown): void {
  send({
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
  });
}

function errorResult(id: JsonRpcId, message: string): void {
  send({
    jsonrpc: '2.0',
    id,
    result: {
      isError: true,
      content: [{ type: 'text', text: message }],
    },
  });
}

async function apiJson(
  method: string,
  path: string,
  body?: BodyInit | null,
  headers: Record<string, string> = {}
): Promise<unknown> {
  if (!SECRET) {
    throw new Error('COUNTY_MASTER_DRAFT_SECRET is not set');
  }
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${SECRET}`,
      ...headers,
    },
    body: body ?? undefined,
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    throw new Error(
      `${method} ${path} failed (${response.status}): ${
        typeof parsed === 'string' ? parsed : JSON.stringify(parsed)
      }`
    );
  }
  return parsed;
}

const TOOLS = [
  {
    name: 'list_counties',
    description: 'List political counties (countyId, countyCode, countyName).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_district_types',
    description: 'List ai_districtTypes for a countyId.',
    inputSchema: {
      type: 'object',
      properties: { countyId: { type: 'number' } },
      required: ['countyId'],
    },
  },
  {
    name: 'list_district_codes',
    description: 'List ai_PoliticalDistrictCodes for a countyId.',
    inputSchema: {
      type: 'object',
      properties: { countyId: { type: 'number' } },
      required: ['countyId'],
    },
  },
  {
    name: 'list_election_types',
    description: 'List canonical ai_Election_Types rows.',
    inputSchema: {
      type: 'object',
      properties: { countyId: { type: 'number' } },
      required: ['countyId'],
    },
  },
  {
    name: 'list_known_elections',
    description:
      'County and statewide vote-history groups by electionDate + electionType.',
    inputSchema: {
      type: 'object',
      properties: { countyId: { type: 'number' } },
      required: ['countyId'],
    },
  },
  {
    name: 'scan_county_master',
    description:
      'Read a local master file. Returns deduped headers, dataRows, and per-column counts. No upload.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'submit_county_master_draft',
    description:
      'POST the file and CountyMasterDraftProposal to /import/county-hub/:countyId/drafts.',
    inputSchema: {
      type: 'object',
      properties: {
        countyId: { type: 'number' },
        path: { type: 'string' },
        proposal: { type: 'object' },
      },
      required: ['countyId', 'path', 'proposal'],
    },
  },
  {
    name: 'check_county_master_draft',
    description: 'Recompute CountyMasterDraftCheck for an uploaded master draft.',
    inputSchema: {
      type: 'object',
      properties: {
        countyId: { type: 'number' },
        uploadId: { type: 'number' },
      },
      required: ['countyId', 'uploadId'],
    },
  },
];

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const countyId = Number(args.countyId);
  switch (name) {
    case 'list_counties': {
      const body = (await apiJson(
        'GET',
        '/api/v1/import/county-master-draft/counties'
      )) as { data?: unknown };
      return body.data;
    }
    case 'list_district_types': {
      const body = (await apiJson(
        'GET',
        `/api/v1/import/county-hub/${countyId}/draft-context`
      )) as { data?: { districtTypes?: unknown } };
      return body.data?.districtTypes ?? [];
    }
    case 'list_district_codes': {
      const body = (await apiJson(
        'GET',
        `/api/v1/import/county-hub/${countyId}/draft-context`
      )) as { data?: { districtCodes?: unknown } };
      return body.data?.districtCodes ?? [];
    }
    case 'list_election_types': {
      const body = (await apiJson(
        'GET',
        `/api/v1/import/county-hub/${countyId}/draft-context`
      )) as { data?: { electionTypes?: unknown } };
      return body.data?.electionTypes ?? [];
    }
    case 'list_known_elections': {
      const body = (await apiJson(
        'GET',
        `/api/v1/import/county-hub/${countyId}/known-elections`
      )) as { data?: unknown };
      return body.data;
    }
    case 'scan_county_master': {
      const filePath = String(args.path ?? '').trim();
      if (!filePath) {
        throw new Error('path is required');
      }
      return scanCountyMaster(filePath);
    }
    case 'submit_county_master_draft': {
      const filePath = String(args.path ?? '').trim();
      if (!filePath) {
        throw new Error('path is required');
      }
      if (!Number.isFinite(countyId) || countyId <= 0) {
        throw new Error('countyId is required');
      }
      const buffer = await readFile(filePath);
      const form = new FormData();
      form.append('proposal', JSON.stringify(args.proposal ?? {}));
      form.append('file', new Blob([new Uint8Array(buffer)]), basename(filePath));
      const body = (await apiJson(
        'POST',
        `/api/v1/import/county-hub/${countyId}/drafts`,
        form
      )) as { data?: unknown };
      return body.data;
    }
    case 'check_county_master_draft': {
      const uploadId = Number(args.uploadId);
      const body = (await apiJson(
        'POST',
        `/api/v1/import/county-hub/${countyId}/uploads/${uploadId}/draft-check`,
        JSON.stringify({}),
        { 'Content-Type': 'application/json' }
      )) as { data?: unknown };
      return body.data;
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handle(message: JsonRpcRequest): Promise<void> {
  const id = message.id ?? null;
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'd2v-mcp-server', version: '0.1.0' },
      },
    });
    return;
  }
  if (message.method === 'notifications/initialized' || message.method === 'ping') {
    if (message.method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    }
    return;
  }
  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (message.method === 'tools/call') {
    const name = String(message.params?.name ?? '');
    try {
      const value = await callTool(name, message.params?.arguments ?? {});
      result(id, value);
    } catch (error) {
      errorResult(id, error instanceof Error ? error.message : String(error));
    }
    return;
  }
  send({
    jsonrpc: '2.0',
    id,
    error: { code: -32_601, message: `Unknown method: ${message.method}` },
  });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  let parsed: JsonRpcRequest;
  try {
    parsed = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return;
  }
  void handle(parsed);
});
