Approval records travel between services during deployment and each record contains the reviewer identity plus the time when the request was accepted for execution.

Approvals remain available during maintenance because storage workers persist every record before acknowledging requests from services across the fleet during scheduled daily deployment windows.

However, storage maintenance still requires a planned window during working hours so operators can restore records promptly after an unexpected failure affects the underlying filesystem.
