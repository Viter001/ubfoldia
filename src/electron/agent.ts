import { isAbsolute, relative } from 'node:path';
import { realpath } from 'node:fs/promises';
import type { Command, Envelope } from '../core/project';
import { BoundedReceiptStore } from '../core/receipts';
import type { ImportResult, State } from '../shared/studio';
import type { ProjectSession } from './session';

export const AGENT_TOOLS = [
  'project_get',
  'assets_import',
  'pages_add',
  'pages_connect',
  'layers_set_visibility',
  'project_save',
] as const;

export type AgentTool = (typeof AGENT_TOOLS)[number];

export type AgentAssets = {
  importMany(paths: string[]): Promise<ImportResult[]>;
};

/**
 * Agent operations reuse the one CommandService owned by ProjectSession.
 * Receipts keyed by projectId + requestId keep retries idempotent; they are
 * cleared whenever the session switches projects.
 */
export class AgentService {
  private readonly receipts: BoundedReceiptStore<unknown>;

  constructor(
    private readonly deps: {
      session: ProjectSession;
      assets: AgentAssets;
      publish: () => Promise<State>;
      maxReceipts?: number;
    },
  ) {
    this.receipts = new BoundedReceiptStore(deps.maxReceipts);
  }

  get receiptCount() {
    return this.receipts.size;
  }

  reset() {
    this.receipts.clear();
  }

  async call(name: string, args: Record<string, any>): Promise<unknown> {
    const session = this.deps.session;
    const service = session.active();
    if (name === 'project_get') {
      return {
        ...(await session.state()),
        tools: [...AGENT_TOOLS],
      };
    }
    const envelope: Envelope = {
      projectId: args.projectId,
      requestId: args.requestId,
      expectedRevision: args.expectedRevision,
    };
    if (envelope.projectId !== service.version.id) throw Error('PROJECT_MISMATCH');
    if (
      typeof envelope.requestId !== 'string' ||
      !envelope.requestId ||
      envelope.requestId.length > 128
    )
      throw Error('INVALID_REQUEST_ID');
    if (!Number.isInteger(envelope.expectedRevision) || envelope.expectedRevision < 0)
      throw Error('INVALID_ENVELOPE');
    const key = service.version.id + ':' + envelope.requestId,
      signature = JSON.stringify({ name, args }),
      receipt = this.receipts.get(key);
    if (receipt) {
      if (receipt.signature !== signature) throw Error('REQUEST_REUSED');
      return receipt.result;
    }
    if (envelope.expectedRevision !== service.version.revision) throw Error('REVISION_CONFLICT');
    let result: unknown;
    if (name === 'assets_import') {
      if (!Array.isArray(args.paths) || args.paths.length > 50) throw Error('INVALID_PATHS');
      const approved: string[] = [];
      const entries: (ImportResult | number)[] = [];
      for (const path of args.paths) {
        if (typeof path !== 'string') throw Error('INVALID_PATHS');
        let actual: string;
        try {
          actual = await realpath(path);
        } catch (error) {
          entries.push({ path, ok: false, error: String(error) });
          continue;
        }
        if (
          !session.approvedRoots.some((base) => {
            const rel = relative(base, actual);
            return !rel.startsWith('..') && !isAbsolute(rel);
          })
        )
          throw Error('SOURCE_NOT_APPROVED：请在工具中授权素材文件夹');
        entries.push(approved.length);
        approved.push(actual);
      }
      const imported = approved.length ? await this.deps.assets.importMany(approved) : [];
      result = {
        results: entries.map((entry, index) =>
          typeof entry === 'number' ? { ...imported[entry], path: args.paths[index] } : entry,
        ),
        revision: service.version.revision,
      };
    } else if (name === 'project_save') {
      await session.save();
      result = { revision: service.version.revision, saved: true };
    } else {
      let command: Command;
      if (name === 'pages_add')
        command = { type: 'page.add', name: args.name, assetId: args.assetId };
      else if (name === 'pages_connect')
        command = {
          type: 'exit.add',
          pageId: args.pageId,
          label: args.label ?? '继续',
          target: args.target,
        };
      else if (name === 'layers_set_visibility')
        command = {
          type: 'layer.patch',
          pageId: args.pageId,
          layerId: args.layerId,
          patch: { visible: args.visible },
        };
      else throw Error('UNKNOWN_TOOL');
      // AgentService owns the single idempotency cache for MCP tools so
      // CommandService does not keep a duplicate receipt map for the same call.
      result = service.execute(command);
    }
    this.receipts.set(
      key,
      { signature, expectedRevision: envelope.expectedRevision, result },
      service.version.revision,
    );
    await this.deps.publish();
    return result;
  }
}
