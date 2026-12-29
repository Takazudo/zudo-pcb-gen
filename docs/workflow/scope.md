# Why the component catalog stays empty

A logical R1 says nothing about an orderable part, its rating or its
physical fit. The examples therefore use the manual inventory with zero
records and CAD disabled. Circuit-doc owns its generated catalog and
checks its evidence contract. PCB Gen owns the circuit, connectivity
checks and synthetic verification table. No circuit is passed to the
component inventory as a verified placement.

The guide uses the published initializer 0.2.4 and runtime 0.5.0 in a
fresh host with ZFB 8.1.2 and zudo-doc 15.0.1. They share the application's
Node 24 toolchain. The application uses ZFB 10.2.1. Keep their dependency
trees separate. Upgrading the guide to runtime 0.7.1 requires a compatible
Node 26 host and newer documentation peers.
