/** Whether process PID (a negative one: any process of that group) is there; one another user's counts. */
export const processLive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
