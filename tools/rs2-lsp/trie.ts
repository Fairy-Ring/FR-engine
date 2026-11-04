/** Copyright (c) 2023-2026 Lost City. MIT: LICENSE.RuneScriptLanguage.
 * Ported from RuneScriptLanguage@d965f1e; only indexing operations are retained. */
class TrieNode {
    children: Map<string, TrieNode>;
    value: string;
    endOfWord: boolean;

    constructor(value: string = '') {
        this.children = new Map<string, TrieNode>();
        this.value = value;
        this.endOfWord = false;
    }
}

export class Trie {
    private root: TrieNode;

    constructor() {
        this.root = new TrieNode();
    }

    insert(word: string): TrieNode | false {
        if (!word) return false;
        let currNode = this.root;
        for (const letter of word) {
            if (!currNode.children.has(letter)) {
                currNode.children.set(letter, new TrieNode(letter));
            }
            currNode = currNode.children.get(letter)!;
        }
        currNode.endOfWord = true;
        return currNode;
    }

    matchLongest(text: string, startIndex: number = 0): number {
        if (!text || startIndex < 0 || startIndex >= text.length) return 0;
        let currNode = this.root;
        let maxLen = 0;
        let length = 0;
        for (let i = startIndex; i < text.length; i++) {
            const ch = text[i]!;
            if (!currNode.children.has(ch)) {
                break;
            }
            currNode = currNode.children.get(ch)!;
            length++;
            if (currNode.endOfWord) {
                maxLen = length;
            }
        }
        return maxLen;
    }
}
