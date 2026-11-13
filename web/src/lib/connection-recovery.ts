/** A transport failure does not establish whether the host is asleep or stopped. */
export function connectionRecovery(error: string) {
  if (/401|expired|revoked|pairing required/i.test(error))
    return {
      title: "Device access needs attention",
      detail: "Check this device’s pairing in Machines on your Tot host.",
    };
  if (/403|forbidden|not approved/i.test(error))
    return {
      title: "Access restricted",
      detail: "Check this device’s permissions on your Tot host.",
    };
  if (/certificate|tls|secure connection/i.test(error))
    return {
      title: "Secure connection failed",
      detail: "Check the host’s HTTPS setup and your device’s date.",
    };
  return {
    title: "Reconnecting to Tot",
    detail:
      "Your conversation and draft are retained. Check that your host is awake and your private network is connected.",
  };
}
