interface TrieNode<TValue> {
	children: Map<number, number>;
	fail: number;
	dictSuffix: number;
	length: number;
	values: TValue[] | null;
}

/**
 * 基于 UTF-16 码元的通用多词 Aho-Corasick 匹配器。
 * 适用于角色提及扫描、设定词条计数等线性时间多词检索场景。
 */
export class MultiTermMatcher<TValue> {
	private nodes: TrieNode<TValue>[] = [
		{ children: new Map(), fail: 0, dictSuffix: 0, length: 0, values: null }
	];
	private built = false;
	private hasTerms = false;

	/**
	 * 插入一个待匹配词条及其关联值。
	 * 调用 build() 之前可重复插入；同一词条默认仅保留首次插入或追加去重值。
	 */
	insert(term: string, value: TValue, keepFirstOnly = false): void {
		if (!term || term.length === 0) return;
		this.built = false;
		let current = 0;
		for (let i = 0; i < term.length; i++) {
			const code = term.charCodeAt(i);
			let next = this.nodes[current].children.get(code);
			if (next === undefined) {
				next = this.nodes.length;
				this.nodes.push({
					children: new Map(),
					fail: 0,
					dictSuffix: 0,
					length: 0,
					values: null
				});
				this.nodes[current].children.set(code, next);
			}
			current = next;
		}
		const node = this.nodes[current];
		node.length = term.length;
		if (!node.values) {
			node.values = [value];
		} else if (!keepFirstOnly && !node.values.includes(value)) {
			node.values.push(value);
		}
		this.hasTerms = true;
	}

	/**
	 * 构建 failure 指针与压缩字典后缀链（dictSuffix）。
	 */
	build(): void {
		if (this.built) return;
		const queue: number[] = [];
		const root = this.nodes[0];

		for (const next of root.children.values()) {
			this.nodes[next].fail = 0;
			this.nodes[next].dictSuffix = 0;
			queue.push(next);
		}

		let head = 0;
		while (head < queue.length) {
			const u = queue[head++];
			const uNode = this.nodes[u];
			for (const [code, v] of uNode.children.entries()) {
				let f = uNode.fail;
				while (f !== 0 && !this.nodes[f].children.has(code)) {
					f = this.nodes[f].fail;
				}
				const failTarget = this.nodes[f].children.get(code) ?? 0;
				const vNode = this.nodes[v];
				vNode.fail = failTarget;
				const failNode = this.nodes[failTarget];
				vNode.dictSuffix = failNode.values ? failTarget : failNode.dictSuffix;
				queue.push(v);
			}
		}

		this.built = true;
	}

	get empty(): boolean {
		return !this.hasTerms;
	}

	/**
	 * 流式扫描文本并返回命中的唯一值集合。
	 * 时间复杂度 O(文本长度 + 命中数)，不产生中间数组分配。
	 */
	scanUnique(text: string, excludeValue?: TValue, into?: Set<TValue>): Set<TValue> {
		const result = into ?? new Set<TValue>();
		if (!this.hasTerms || !text) return result;
		if (!this.built) this.build();

		let state = 0;
		const nodes = this.nodes;
		for (let i = 0; i < text.length; i++) {
			const code = text.charCodeAt(i);
			let next = nodes[state].children.get(code);
			while (next === undefined && state !== 0) {
				state = nodes[state].fail;
				next = nodes[state].children.get(code);
			}
			state = next ?? 0;

			let matchIdx = nodes[state].values ? state : nodes[state].dictSuffix;
			while (matchIdx !== 0) {
				const vals = nodes[matchIdx].values;
				if (vals) {
					for (let j = 0; j < vals.length; j++) {
						const val = vals[j];
						if (excludeValue === undefined || val !== excludeValue) {
							result.add(val);
						}
					}
				}
				matchIdx = nodes[matchIdx].dictSuffix;
			}
		}

		return result;
	}

	/**
	 * 按「最左优先、同起点最长优先、互不重叠」语义统计各值的出现次数。
	 * 与按长度降序构造的 JS 正则 `(a|b|...)` 全局匹配行为一致。
	 */
	countLeftmostLongest(text: string): Map<TValue, number> {
		const counts = new Map<TValue, number>();
		if (!this.hasTerms || !text) return counts;
		if (!this.built) this.build();

		const starts: number[] = [];
		const ends: number[] = [];
		const vals: TValue[] = [];
		const nodes = this.nodes;

		let state = 0;
		for (let i = 0; i < text.length; i++) {
			const code = text.charCodeAt(i);
			let next = nodes[state].children.get(code);
			while (next === undefined && state !== 0) {
				state = nodes[state].fail;
				next = nodes[state].children.get(code);
			}
			state = next ?? 0;

			let matchIdx = nodes[state].values ? state : nodes[state].dictSuffix;
			while (matchIdx !== 0) {
				const node = nodes[matchIdx];
				if (node.values && node.values.length > 0) {
					starts.push(i - node.length + 1);
					ends.push(i + 1);
					vals.push(node.values[0]);
				}
				matchIdx = node.dictSuffix;
			}
		}

		const count = starts.length;
		if (count === 0) return counts;

		const order = new Array<number>(count);
		for (let i = 0; i < count; i++) order[i] = i;
		order.sort((a, b) => {
			const startDiff = starts[a] - starts[b];
			if (startDiff !== 0) return startDiff;
			return ends[b] - ends[a];
		});

		let cursor = 0;
		for (let i = 0; i < count; i++) {
			const idx = order[i];
			const start = starts[idx];
			if (start < cursor) continue;
			cursor = ends[idx];
			const val = vals[idx];
			counts.set(val, (counts.get(val) ?? 0) + 1);
		}

		return counts;
	}
}
