# csvclean

A zero-dependency CSV cleaning CLI for Node 24. Trim, dedupe, validate, reshape and re-emit CSV files without uploading them anywhere.

Paid CSV-cleaning services charge you to paste a spreadsheet into a web form. `csvclean` does the same job locally, in a pipeline, on files too big to paste:

- **Zero dependencies.** Nothing but Node itself.
- **Streams.** The parser is fed chunk by chunk, so a multi-GB file costs one chunk of memory (dedupe keys and the `--strict` buffer excepted).
- **Composable.** Every operation is a flag; combine them in one pass.
- **Honest.** Invalid rows are reported with row numbers and reasons, never silently mangled.

## Requirements

Node 24 or newer. That is the whole list: Node 24 runs the TypeScript sources directly, so there is no build step and nothing to install.

```sh
git clone https://github.com/shivang-jindal/csvclean.git
cd csvclean
node src/cli.ts --help
```

Optionally link it onto your PATH as `csvclean`:

```sh
npm link
csvclean --help
```

## Usage

```sh
csvclean [input.csv] [options]
cat input.csv | csvclean --trim --dedupe
```

The first record is treated as the header (unless `--no-header`). Input is UTF-8 (a BOM is fine); output uses `\n` line endings and goes to stdout unless `--out` is given.

```
Header operations (applied in this order):
  --no-header              no header record: name the columns column_1, column_2, ...
                           and treat the first record as data
  --normalize-headers      lowercase, snake_case and deduplicate header names
  --rename old=new         rename a column (repeatable; "a=b,c=d" is allowed)
  --keep-cols a,b          keep only these columns, in this order
  --drop-cols a,b          remove these columns

Row operations (applied in this order):
  --trim                   trim surrounding whitespace from every field
  --drop-empty             drop rows where every field is empty
  --pad                    fill missing trailing fields with empty values
  --validate col:type,...  validate columns; types: int, number, date, email, required
  --dedupe                 drop duplicate rows (the first occurrence wins)
  --key a,b                with --dedupe: only compare these columns

Output:
  --json                   output rows as a JSON array of objects
  --report                 print a summary to stderr (rows in/out, duplicates, invalid rows)
  --strict                 if any row is invalid, write nothing and exit 2
  --delimiter <char>       input and output delimiter (default ","; "\t" for tab)
  --out <file>             write output to a file instead of stdout
```

## Config file

Defaults can live in a JSON config file instead of being retyped on every run. Keys are the long option names without the leading dashes:

```json
{
  "trim": true,
  "dedupe": true,
  "validate": ["email:email", "age:int"],
  "delimiter": ";"
}
```

Lookup order, lowest to highest precedence:

1. `~/.csvcleanrc.json` (`%USERPROFILE%` on Windows when `HOME` is unset)
2. `./.csvcleanrc.json` in the working directory
3. `$CSVCLEAN_CONFIG`
4. `--config <file>`

Only the highest-priority file that exists is read. Command-line flags always override the file; for repeatable options (`--key`, `--validate`, `--keep-cols`, `--drop-cols`, `--rename`) a flag on the command line replaces the file's whole list. An explicitly named file (`--config` or `$CSVCLEAN_CONFIG`) that does not exist is an error; the rc files are optional.


## Examples

Trim whitespace, normalize `Name,E-mail,Age,City` into `name,e_mail,age,city`, and drop the duplicate row:

```sh
$ csvclean users.csv --trim --normalize-headers --dedupe --report
name,e_mail,age,city
Alice,alice@example.com,30,Berlin
Bob,bob@example.com,25,Paris
Carol,not-an-email,abc,London
csvclean report
  rows in        4
  rows out       3
  duplicates     1
  empty rows     0
  invalid rows   0
```

Validate and fail loudly in a pipeline (exit code 2, nothing written):

```sh
$ csvclean orders.csv --validate email:email,age:int --strict
csvclean report
  rows in        4
  rows out       2
  duplicates     0
  empty rows     0
  invalid rows   2

invalid rows (--strict, no output written):
  row 2 (line 3): age: expected int, got "not-a-number"
  row 3 (line 4): expected 2 fields, got 1
$ echo $?
2
```

Get structured rows, with quoted fields including embedded commas and newlines:

```sh
$ csvclean notes.csv --json
[
  {"id":"1","note":"hello, world"},
  {"id":"2","note":"line one\nline two"},
  {"id":"3","note":"say \"hi\""}
]
```

Reshape only what you need:

```sh
$ csvclean data.csv --keep-cols name,email --rename name=full_name --out cleaned.csv
```

Deduplicate on a subset of columns:

```sh
$ csvclean events.csv --dedupe --key user_id,event --report
```

Read a headerless file and name the columns yourself:

```sh
$ csvclean metrics.csv --no-header --rename column_1=timestamp,column_2=value --json
```

Repair rows with missing trailing fields instead of dropping them:

```sh
$ csvclean export.csv --pad --report
```

## Validation types

| Type       | Accepts                                                        |
| ---------- | -------------------------------------------------------------- |
| `int`      | Optional sign and digits: `42`, `-7`                            |
| `number`   | Decimals and exponents: `3.14`, `-1e5`                          |
| `date`     | ISO 8601: `2024-02-29`, or `2024-01-31T23:59:59Z`               |
| `email`    | `local@domain.tld`                                             |
| `required` | Anything non-empty                                             |

Empty cells pass `int`, `number`, `date` and `email` (there is nothing to check) and fail `required`. Combine checks on one column:

```sh
csvclean users.csv --validate "email:email,email:required,age:int"
```

A row is also invalid when its field count does not match the header. Invalid rows are skipped by default and listed in `--report` with the row number, the physical line and every reason. With `--strict` nothing is written and the exit code is 2. With `--pad`, short rows are filled with empty fields first (and counted in the report) instead of being skipped.

## Report

`--report` writes a summary to **stderr**, so it never pollutes the CSV on stdout:

```
csvclean report
  rows in        120
  rows out       110
  duplicates     5
  empty rows     2
  invalid rows   3

invalid rows (skipped):
  row 4 (line 6): age: expected int, got "x"
```

`row` counts data rows (the header is not a row); `line` is the physical line in the input, which differs from the row number when quoted fields span multiple lines.

## Exit codes

| Code | Meaning                                  |
| ---- | ---------------------------------------- |
| 0    | Success                                  |
| 1    | Usage or I/O error                       |
| 2    | Invalid rows found with `--strict`       |

## Limits

- Ragged rows (field count mismatch) are reported as invalid, not repaired -
  except short rows with `--pad`, which are filled with empty fields.
- One delimiter character, shared by input and output. No multi-character delimiters.
- Input is assumed UTF-8. Other encodings are not detected or converted.
- Output always uses `\n` line endings.
- `--dedupe` keeps a set of seen keys in memory; `--strict` buffers the output until every row is known to be valid. Everything else streams.
- The parser is lenient by design: stray quotes stay as text, and an unterminated quoted field is closed at end of input with a warning on stderr.
- `date` checks the ISO 8601 shape and a real calendar date; it does not parse arbitrary locale formats like `31/01/2024`.

## Development

```sh
node --test        # run the test suite
node src/cli.ts    # run the CLI
```

Tests use `node:test` and fixture CSVs under `test/fixtures/`. Type checking is optional and needs TypeScript plus `@types/node` installed separately; the runtime never does.

## License

MIT - see [LICENSE](LICENSE).
