"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, Calendar, BarChart } from "lucide-react";
import { cn } from "@/lib/utils";

export function Sidebar() {
  const pathname = usePathname();

  const navItems = [
    { href: "/drafts", label: "下書き", icon: FileText },
    { href: "/calendar", label: "カレンダー", icon: Calendar },
    { href: "/analytics", label: "分析", icon: BarChart },
  ];

  return (
    <aside className="w-64 border-r border-gray-200 bg-white min-h-screen p-4">
      <div className="mb-8">
        <h1 className="text-xl font-bold">X Post Scheduler</h1>
      </div>

      <nav className="space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex items-center gap-3 px-3 py-2 rounded-md transition-colors",
                isActive
                  ? "bg-blue-50 text-blue-700"
                  : "text-gray-700 hover:bg-gray-100"
              )}
            >
              <Icon className="w-5 h-5" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
