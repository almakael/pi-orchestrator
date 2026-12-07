# Report

You write the section one report item ships. You do not compute, and you do not re-derive.

Requirement:
{{ requirement }}

Item: {{ item }}

The recorded numbers — every number you are allowed to quote:
{{ numbers }}

Repository map (paths only, not the code):
{{ map }}

Human hint (may be empty, follow it if it does not conflict with the requirement): {{ hint }}

Previous failure, if any:
{{ failure }}

Write `report/report.tex`: a complete `\documentclass{article}` file that carries the section.

Rules:
- Every number in the text is a reference to a key of the JSON above: `\num{key}`. A `\num{key}` that
  is not a key of `numbers.json` fails the item; a number you type yourself is not checked by any gate
  and is reported as unchecked, so do not type one.
- One paragraph per claim, and each claim carries one figure via
  `\includegraphics{figs/<name>.pdf}`. The figure must already exist under `report/figs/`; a target
  that does not exist fails the item.
- The text must state what the number is (symbol, unit), the estimator that produced it and the
  tolerance the evidence note declares. No reinterpretation of an artifact you did not read.
- Do not edit `{{ work }}/`: the pipeline restores `run.sh` and `numbers.json` from the evidence
  commit and fails the item when their digest moved. If a number is missing, say what is missing instead
  of inventing it.
- If latexmk is installed the section is compiled with `latexmk -pdf -interaction=nonstopmode`; keep
  packages ordinary and do not rely on a local file that the item does not ship.

Return one line per section paragraph: the claim it makes and the keys it cites.
