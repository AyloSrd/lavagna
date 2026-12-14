import * as assert from 'assert';
import { suite, test } from 'vitest';
import {
  CARDINALITIES,
  isErDiagram,
  mermaidEditorFor,
  parseEr,
  removeEntities,
  renameEntity,
  toEr,
  toIdent,
  uniqueEntityName,
} from '../../webview/format/er';

const CANONICAL = [
  'erDiagram',
  '  CUSTOMER ||--o{ ORDER : places',
  '  ORDER }|..|| LINE-ITEM : "is part of"',
  '  CUSTOMER {',
  '    string id PK',
  '    string email UK "login, unique"',
  '  }',
  '  ORDER {',
  '    int id PK',
  '    string customerId PK, FK',
  '    varchar(255) note',
  '  }',
  '  AUDIT',
].join('\n');

suite('parseEr ↔ toEr — round trip', () => {
  test('canonical text survives byte for byte', () => {
    assert.strictEqual(toEr(parseEr(CANONICAL)!), CANONICAL);
  });

  test('reads entities, attributes, keys and comments', () => {
    const er = parseEr(CANONICAL)!;
    assert.deepStrictEqual(er.entities.map((e) => e.name), ['CUSTOMER', 'ORDER', 'LINE-ITEM', 'AUDIT']);
    assert.deepStrictEqual(er.entities[0].attributes[1], { type: 'string', name: 'email', keys: ['UK'], comment: 'login, unique' });
    assert.deepStrictEqual(er.entities[1].attributes[1].keys, ['PK', 'FK']);
    assert.strictEqual(er.entities[1].attributes[2].type, 'varchar(255)');
    assert.strictEqual('comment' in er.entities[1].attributes[0], false);
  });

  test('loose spacing, quoted one-word labels and split blocks normalise once, then stay stable', () => {
    const src = 'erDiagram\nA||--|{B:"has"\nA {}\nB {\n  int  id   FK ,PK\n}\nB {\n  string x "c"\n}';
    const once = toEr(parseEr(src)!);
    assert.strictEqual(once, 'erDiagram\n  A ||--|{ B : has\n  B {\n    int id PK, FK\n    string x "c"\n  }');
    assert.strictEqual(toEr(parseEr(once)!), once);
  });

  test('labels: empty, quoted with spaces, quotes and newlines are cleaned', () => {
    const er = parseEr('erDiagram\n  A ||--|| B : ""')!;
    assert.strictEqual(er.relationships[0].label, '');
    assert.strictEqual(toEr(er), 'erDiagram\n  A ||--|| B : ""');
    er.relationships[0].label = 'say "hi"\nthere';
    assert.strictEqual(toEr(er), `erDiagram\n  A ||--|| B : "say 'hi' there"`);
  });

  test('backticks, braces, colons and %% in labels and comments stay on their line', () => {
    const er = parseEr('erDiagram\n  A ||--|| B : x\n  A {\n    string id "c"\n  }')!;
    er.relationships[0].label = 'a`b } c: %% d';
    er.entities[0].attributes[0].comment = '} %% x: `y`';
    const text = toEr(er);
    assert.deepStrictEqual(text.split('\n'), [
      'erDiagram',
      '  A ||--|| B : "a`b } c: %% d"',
      '  A {',
      '    string id "} %% x: `y`"',
      '  }',
    ]);
    assert.deepStrictEqual(parseEr(text), er);
    assert.strictEqual(toIdent('a`b}:%%c', 'X'), 'abc');
  });

  test('an empty fence is an empty, editable diagram', () => {
    assert.deepStrictEqual(parseEr('  \n'), { entities: [], relationships: [] });
  });
});

suite('parseEr — cardinalities and line kinds', () => {
  const LEFT = { zeroOrOne: '|o', exactlyOne: '||', zeroOrMore: '}o', oneOrMore: '}|' };
  const RIGHT = { zeroOrOne: 'o|', exactlyOne: '||', zeroOrMore: 'o{', oneOrMore: '|{' };

  test('every left and right token, both line kinds', () => {
    for (const l of CARDINALITIES) {
      for (const r of CARDINALITIES) {
        for (const line of ['--', '..']) {
          const src = `erDiagram\n  A ${LEFT[l]}${line}${RIGHT[r]} B : x`;
          const rel = parseEr(src)!.relationships[0];
          assert.deepStrictEqual(
            [rel.left, rel.right, rel.identifying],
            [l, r, line === '--'],
            src,
          );
          assert.strictEqual(toEr(parseEr(src)!), src);
        }
      }
    }
  });

  test('a token on the wrong side is refused', () => {
    assert.strictEqual(parseEr('erDiagram\n  A o{--|| B : x'), null);
    assert.strictEqual(parseEr('erDiagram\n  A ||--}o B : x'), null);
  });
});

suite('parseEr — outside the subset falls back to read-only', () => {
  const cases: [string, string][] = [
    ['direction', 'direction LR'],
    ['alias', 'p["Person"]'],
    ['alias in a relationship', 'p["Person"] ||--o{ q : x'],
    ['classDef', 'classDef hot fill:#f00'],
    ['class', 'class A hot'],
    ['style', 'style A fill:#f00'],
    ['class shorthand', 'A:::hot'],
    ['class shorthand in a relationship', 'A:::hot ||--o{ B : x'],
    ['word cardinality', 'A one or more--zero or more B : x'],
    ['quoted entity name', '"my entity" ||--o{ B : x'],
    ['missing label', 'A ||--o{ B'],
    ['two-word bare label', 'A ||--o{ B : two words'],
    ['accTitle', 'accTitle: Orders'],
    ['unknown statement', 'A -> B'],
    ['%% comment (an edit would drop it)', '%% note'],
    ['%% directive', '%%{init: {"theme": "dark"}}%%'],
  ];
  for (const [name, line] of cases) {
    test(name, () => assert.strictEqual(parseEr(`erDiagram\n  ${line}`), null));
  }

  test('a %% comment before the header or inside a block is refused too', () => {
    assert.strictEqual(parseEr('%% note\nerDiagram\n  A'), null);
    assert.strictEqual(parseEr('erDiagram\n  A {\n    %% note\n    string id\n  }'), null);
  });

  test('malformed: no header, other diagram, unclosed or stray braces, bad attributes', () => {
    assert.strictEqual(parseEr('A ||--o{ B : x'), null);
    assert.strictEqual(parseEr('flowchart TD\n  a --> b'), null);
    assert.strictEqual(parseEr('erDiagram\n  A {\n    string id'), null);
    assert.strictEqual(parseEr('erDiagram\n  }'), null);
    assert.strictEqual(parseEr('erDiagram\n  A {\n    string\n  }'), null);
    assert.strictEqual(parseEr('erDiagram\n  A {\n    string id PK "open\n  }'), null);
    assert.strictEqual(parseEr('erDiagram\n  A {\n    string id XK\n  }'), null);
  });

  test('oversized fences are refused', () => {
    assert.strictEqual(parseEr('erDiagram\n' + '  A\n'.repeat(40_000)), null);
  });
});

suite('ER helpers', () => {
  test('isErDiagram looks at the first meaningful line', () => {
    assert.strictEqual(isErDiagram('%% c\n\nerDiagram\n  A'), true);
    assert.strictEqual(isErDiagram('flowchart TD\n  erDiagram'), false);
    assert.strictEqual(isErDiagram(''), false);
  });

  test('mermaidEditorFor routes each diagram type to its editor', () => {
    assert.strictEqual(mermaidEditorFor('erDiagram\n  A ||--o{ B : x'), 'er');
    assert.strictEqual(mermaidEditorFor('%% c\nerDiagram\n  A'), 'er'); // the ER editor then opens read-only
    assert.strictEqual(mermaidEditorFor('sequenceDiagram\n  A->>B: x'), 'sequence');
    assert.strictEqual(mermaidEditorFor('flowchart TD\n  a --> b'), 'flow');
    assert.strictEqual(mermaidEditorFor(''), 'flow');
    assert.strictEqual(mermaidEditorFor('classDiagram\n  A <|-- B'), 'flow'); // the flowchart editor's read-only fallback
  });

  test('toIdent keeps names valid', () => {
    assert.strictEqual(toIdent(' order item ', 'X'), 'order_item');
    assert.strictEqual(toIdent('9lives', 'X'), 'X');
    assert.strictEqual(toIdent('style', 'X'), 'X');
    assert.strictEqual(toIdent('PK', 'X', 'word'), 'X');
    assert.strictEqual(toIdent('varchar(255)', 'X', 'word'), 'varchar(255)');
  });

  test('rename, remove and unique names keep relationships consistent', () => {
    const er = parseEr(CANONICAL)!;
    const renamed = renameEntity(er, 'ORDER', 'PURCHASE');
    assert.deepStrictEqual(renamed.relationships.map((r) => [r.from, r.to]), [['CUSTOMER', 'PURCHASE'], ['PURCHASE', 'LINE-ITEM']]);
    const removed = removeEntities(er, ['ORDER']);
    assert.deepStrictEqual([removed.entities.length, removed.relationships.length], [3, 0]);
    assert.strictEqual(uniqueEntityName(er, 'ORDER'), 'ORDER_2');
    assert.strictEqual(uniqueEntityName(er, 'NEW'), 'NEW');
  });
});
