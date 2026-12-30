import { StateEffect } from '@codemirror/state';

export interface DismissProofreadingInstancePayload {
	from: number;
	to: number;
	ruleId: string;
	original: string;
}

export const forceProofreadingUpdate = StateEffect.define<null>();
export const dismissProofreadingInstance = StateEffect.define<DismissProofreadingInstancePayload>();
