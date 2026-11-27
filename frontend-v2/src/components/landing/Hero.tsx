"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { motion } from "framer-motion";
import { useAuth } from "@/context/AuthContext";

export function Hero() {
  const { user, loading } = useAuth();

  return (
    <section className="relative isolate flex min-h-[500px] w-full items-center overflow-hidden border-b border-emerald-100/80 bg-[#fbfffc] px-4 pb-16 pt-28 text-foreground dark:border-emerald-950 dark:bg-slate-950 sm:px-6 lg:min-h-[620px] lg:pb-20 lg:pt-28">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 lg:left-[8%]">
        <Image
          src="/images/cu-homepage-hero.jpg"
          alt=""
          fill
          preload
          sizes="100vw"
          className="object-cover object-[57%_center] opacity-70 dark:opacity-65 lg:object-center"
        />
        <div className="absolute inset-0 bg-[linear-gradient(180deg,#fbfffc_0%,rgba(251,255,252,0.84)_45%,rgba(251,255,252,0.22)_100%)] dark:bg-[linear-gradient(180deg,#020617_0%,rgba(2,6,23,0.84)_45%,rgba(2,6,23,0.2)_100%)] lg:bg-[linear-gradient(90deg,#fbfffc_0%,rgba(251,255,252,0.93)_22%,rgba(251,255,252,0.16)_58%,transparent_80%)] lg:dark:bg-[linear-gradient(90deg,#020617_0%,rgba(2,6,23,0.92)_22%,rgba(2,6,23,0.18)_58%,transparent_80%)]" />
      </div>
      <div className="relative mx-auto w-full max-w-7xl">
        <div className="flex max-w-[32rem] flex-col items-start space-y-6 text-left">
          <motion.h1 initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, delay: 0.1 }} className="select-none text-4xl font-extrabold leading-[1.08] tracking-[-0.04em] text-slate-950 dark:text-white sm:text-5xl lg:text-[58px]">
            Build Stronger<br className="hidden sm:inline" /> Coding Skills.
          </motion.h1>
          <motion.p initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, delay: 0.2 }} className="max-w-lg text-base leading-relaxed text-slate-800 dark:text-slate-200 sm:text-lg">
            Practice data structures and algorithms, take proctored assessments, and prepare for technical interviews.
          </motion.p>
          <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, delay: 0.3 }} className="flex w-full flex-col items-stretch gap-3.5 pt-1 sm:w-auto sm:flex-row sm:items-center">
            {!loading && !user && (
              <Link href="/login" className="group inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-6 text-sm font-bold text-white shadow-sm transition hover:scale-[1.02] hover:bg-emerald-800 hover:shadow-md active:scale-[0.98] dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400">
                <span>Log In</span><ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </Link>
            )}
            <Link href="/assessments" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white/85 px-6 text-sm font-semibold text-slate-800 shadow-sm backdrop-blur transition hover:border-emerald-300 hover:bg-emerald-50/80 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-100 dark:hover:bg-slate-800">
              View Assessments
            </Link>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
