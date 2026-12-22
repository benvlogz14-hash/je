# Vendored FEC JSON schemas

These files are copied unchanged from the FEC's own repository
[fecgov/fecfile-validate](https://github.com/fecgov/fecfile-validate), folder `schema/`, branch `main`, fetched
2026-12-22 from `https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/<name>.json`. They describe the
.fec format version 8.3 (the files say `8.3.0.1`; the transaction-type files say `v0.0.0.0`).

Campaign HQ uses them in `../fec.rs` for two things: the column order of every record (`fec_spec.COL_SEQ`) and
checking every record before it is written (types, lengths, patterns, required fields and the `allOf` / `if` /
`then` rules). The draft .fec is still only a draft: the treasurer validates and files it in FECFile.

## Licence

fecfile-validate's `license.md` says the project "is covered by the FEC's
[Default License](https://github.com/fecgov/FEC/blob/master/LICENSE.md)": a mix of open source works and "open source
work by the U.S. government that is in the public domain". These schema files are the FEC's own work (generated from
the FEC Format spreadsheet in the FEC Vendor Pack, per the project README), so they are U.S. government works in the
public domain. The FEC's licence also notes that contributor lists in FEC data may not be used for commercial purposes
or to solicit donations; these files hold no contributor data.

## Files and SHA-256

```
9c1a574ee66df6b94fa2987c1da8caef6bb0556704e1c3c66e133dcfdc98a8b3  F3.json
6067299619e15dcb19aae2e90a0ed3c7d09782bbd177787a8bef8643a050db99  HDR.json
d55cba421009a1c8ce276a21a8b4e91bafb6b43cdf05574f46809a8bdc8e2811  INDIVIDUAL_RECEIPT.json
b2823c814c185049c035a7e656ae22bf351633b49b0a5034fd5e8b02c7e22dc5  PAC_RECEIPT.json
1b2eb8e5e1b4fc9ff6da82fc9e66a189a96ef938d02a9e8aa02fdf7d0986354e  PARTY_RECEIPT.json
40ca6d8aa8c68c27227fcdd8b5a0f88885e98caf350ba50a943c40bc186f4d6d  SchA.json
172c46a4c9df78efc4d2b7ea75575ff1f987bc4c32f3a98415e0e0fc20d4f553  SchB.json
54d58c1214a247931042600d60516938c28afa51b1550f77958e30097908322a  SchC.json
04c6098316d6482c8f10f0020509df7b0c514e62f82d1b164c9550c0c6109e8a  SchD.json
8404d2c154766885711a4fc20ca7b86c2e8a190667aa1e6ec68ff5cf5e1a3702  Text.json
```
