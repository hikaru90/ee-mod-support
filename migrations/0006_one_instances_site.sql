-- At most one `instances` site (the eigenEnterprise-customers channel): a request with a pass and no
-- site id goes to it. Adds only (expand).
CREATE UNIQUE INDEX "site_one_instances" ON "site" ("kind") WHERE "kind" = 'instances';
