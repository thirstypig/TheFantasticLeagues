-- Football Squares: new enums and tables only; no existing table changes.
-- Every statement is guarded so a re-run can't fail the boot (42710 -> P3009 freeze).
-- No CONCURRENTLY: Prisma runs each migration inside a transaction.

DO $$ BEGIN
  CREATE TYPE "SquaresSport" AS ENUM ('NFL', 'NCAAF');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SquaresStatus" AS ENUM ('OPEN', 'LOCKED', 'FINAL', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SquaresPeriod" AS ENUM ('Q1', 'HALF', 'Q3', 'FINAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SquaresPrizeMode" AS ENUM ('SHARE_OF_SOLD', 'FULL_BOARD');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SquaresPayKind" AS ENUM ('BUY_IN', 'PRIZE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SquaresPayStatus" AS ENUM ('NOT_PAID', 'SENT', 'CONFIRMED', 'VOID');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "SquaresBoard" (
    "id" SERIAL NOT NULL,
    "commissionerUserId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "sport" "SquaresSport" NOT NULL,
    "espnEventId" TEXT,
    "awayTeam" TEXT NOT NULL,
    "homeTeam" TEXT NOT NULL,
    "awayAbbr" TEXT,
    "homeAbbr" TEXT,
    "awayLogoUrl" TEXT,
    "homeLogoUrl" TEXT,
    "kickoffAt" TIMESTAMP(3) NOT NULL,
    "gridSize" INTEGER NOT NULL DEFAULT 10,
    "priceCents" INTEGER NOT NULL,
    "payoutSplit" INTEGER[],
    "maxSquaresPerUser" INTEGER,
    "status" "SquaresStatus" NOT NULL DEFAULT 'OPEN',
    "inviteToken" TEXT NOT NULL,
    "colDigits" INTEGER[],
    "rowDigits" INTEGER[],
    "prizeMode" "SquaresPrizeMode",
    "lockedAt" TIMESTAMP(3),
    "lockedByUserId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SquaresBoard_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SquaresMember" (
    "id" SERIAL NOT NULL,
    "boardId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "displayName" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SquaresMember_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SquaresClaim" (
    "id" SERIAL NOT NULL,
    "boardId" INTEGER NOT NULL,
    "row" INTEGER NOT NULL,
    "col" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SquaresClaim_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SquaresScore" (
    "id" SERIAL NOT NULL,
    "boardId" INTEGER NOT NULL,
    "period" "SquaresPeriod" NOT NULL,
    "awayScore" INTEGER NOT NULL,
    "homeScore" INTEGER NOT NULL,
    "enteredByUserId" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SquaresScore_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SquaresPayment" (
    "id" SERIAL NOT NULL,
    "boardId" INTEGER NOT NULL,
    "fromUserId" INTEGER NOT NULL,
    "toUserId" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "kind" "SquaresPayKind" NOT NULL,
    "period" "SquaresPeriod",
    "status" "SquaresPayStatus" NOT NULL DEFAULT 'NOT_PAID',
    "sentAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "voidedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SquaresPayment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SquaresBoard_inviteToken_key" ON "SquaresBoard"("inviteToken");

CREATE INDEX IF NOT EXISTS "SquaresBoard_commissionerUserId_idx" ON "SquaresBoard"("commissionerUserId");

CREATE INDEX IF NOT EXISTS "SquaresMember_userId_idx" ON "SquaresMember"("userId");

CREATE UNIQUE INDEX IF NOT EXISTS "SquaresMember_boardId_userId_key" ON "SquaresMember"("boardId", "userId");

CREATE INDEX IF NOT EXISTS "SquaresClaim_boardId_userId_idx" ON "SquaresClaim"("boardId", "userId");

CREATE UNIQUE INDEX IF NOT EXISTS "SquaresClaim_boardId_row_col_key" ON "SquaresClaim"("boardId", "row", "col");

CREATE UNIQUE INDEX IF NOT EXISTS "SquaresScore_boardId_period_key" ON "SquaresScore"("boardId", "period");

CREATE INDEX IF NOT EXISTS "SquaresPayment_boardId_idx" ON "SquaresPayment"("boardId");

CREATE INDEX IF NOT EXISTS "SquaresPayment_fromUserId_idx" ON "SquaresPayment"("fromUserId");

CREATE INDEX IF NOT EXISTS "SquaresPayment_toUserId_idx" ON "SquaresPayment"("toUserId");

DO $$ BEGIN
  ALTER TABLE "SquaresBoard" ADD CONSTRAINT "SquaresBoard_commissionerUserId_fkey" FOREIGN KEY ("commissionerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresMember" ADD CONSTRAINT "SquaresMember_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "SquaresBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresMember" ADD CONSTRAINT "SquaresMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresClaim" ADD CONSTRAINT "SquaresClaim_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "SquaresBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresClaim" ADD CONSTRAINT "SquaresClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresScore" ADD CONSTRAINT "SquaresScore_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "SquaresBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresScore" ADD CONSTRAINT "SquaresScore_enteredByUserId_fkey" FOREIGN KEY ("enteredByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresPayment" ADD CONSTRAINT "SquaresPayment_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "SquaresBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresPayment" ADD CONSTRAINT "SquaresPayment_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresPayment" ADD CONSTRAINT "SquaresPayment_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresBoard" ADD CONSTRAINT "SquaresBoard_gridSize_check" CHECK ("gridSize" IN (5, 10));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresBoard" ADD CONSTRAINT "SquaresBoard_priceCents_check" CHECK ("priceCents" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresClaim" ADD CONSTRAINT "SquaresClaim_cell_check" CHECK ("row" BETWEEN 0 AND 9 AND "col" BETWEEN 0 AND 9);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresScore" ADD CONSTRAINT "SquaresScore_nonneg_check" CHECK ("awayScore" >= 0 AND "homeScore" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresPayment" ADD CONSTRAINT "SquaresPayment_amount_check" CHECK ("amountCents" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "SquaresPayment" ADD CONSTRAINT "SquaresPayment_parties_check" CHECK ("fromUserId" <> "toUserId");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Row-level security on, with no policies: Supabase's REST API (anon/authenticated
-- roles) can't read or write these tables. The server connects as the owner role,
-- which bypasses RLS, so it is unaffected.
ALTER TABLE "SquaresBoard" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SquaresMember" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SquaresClaim" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SquaresScore" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SquaresPayment" ENABLE ROW LEVEL SECURITY;
