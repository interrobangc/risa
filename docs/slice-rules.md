# Risa's slice rules additions

Read after the generic slice rules doc (`risa doc slice-rules`).

## No-go areas

- the code that merges or lands a branch, not code whose output a landing reads;
- taking, holding or freeing a lease or a lock;
- how the backlog store or its registry is written;
- how a session record is written or read back.
