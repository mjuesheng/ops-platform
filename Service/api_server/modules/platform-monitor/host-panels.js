'use strict';

// Metric definitions match the monitoring console's host overview.
const HOST_PANELS = [
  {
    key: 'cpu',
    title: '节点 CPU 使用率',
    unit: '%',
    scale: 1,
    name_labels: ['instance'],
    threshold: 85,
    exprs: ['100 - avg by (instance) (rate(node_cpu_seconds_total{cluster=~"$cluster",mode="idle"}[5m])) * 100'],
  },
  {
    key: 'mem',
    title: '节点内存使用率',
    unit: '%',
    scale: 1,
    name_labels: ['instance'],
    threshold: 85,
    exprs: [
      '(1 - node_memory_MemAvailable_bytes{cluster=~"$cluster"} / node_memory_MemTotal_bytes{cluster=~"$cluster"}) * 100',
    ],
  },
  {
    key: 'load',
    title: '负载饱和度（load1 / 核数）',
    unit: '',
    scale: 1,
    name_labels: ['instance'],
    exprs: [
      'sum by (instance) (node_load1{cluster=~"$cluster"}) / count by (instance) (node_cpu_seconds_total{cluster=~"$cluster",mode="idle"})',
    ],
  },
  {
    key: 'disk',
    title: '磁盘使用率 Top 10（按挂载点）',
    unit: '%',
    scale: 1,
    name_labels: ['instance', 'mountpoint'],
    threshold: 85,
    exprs: [
      'topk(10, label_replace(max by (instance, mountpoint) ((1 - node_filesystem_avail_bytes{cluster=~"$cluster",fstype!~"tmpfs|overlay|squashfs",mountpoint!~".*kubelet.*|/var/lib/(docker|etcd|containerd|rancher|xaasos).*"} / node_filesystem_size_bytes{cluster=~"$cluster",fstype!~"tmpfs|overlay|squashfs",mountpoint!~".*kubelet.*|/var/lib/(docker|etcd|containerd|rancher|xaasos).*"}) * 100), "instance", "$1", "instance", "([^:]+):.*"))',
    ],
  },
  {
    key: 'net',
    title: '网络吞吐（收 / 发）',
    unit: 'MiB/s',
    scale: 1 / 1_048_576,
    name_labels: ['instance', 'device'],
    expr_labels: ['收', '发'],
    exprs: [
      'sum by (instance, device) (rate(node_network_receive_bytes_total{cluster=~"$cluster",device!~"lo|veth.*|docker.*|cali.*"}[5m]))',
      'sum by (instance, device) (rate(node_network_transmit_bytes_total{cluster=~"$cluster",device!~"lo|veth.*|docker.*|cali.*"}[5m]))',
    ],
  },
  {
    key: 'diskio',
    title: '磁盘 IO（读 / 写）',
    unit: 'MiB/s',
    scale: 1 / 1_048_576,
    name_labels: ['instance'],
    expr_labels: ['读', '写'],
    exprs: [
      'sum by (instance) (rate(node_disk_read_bytes_total{cluster=~"$cluster"}[5m]))',
      'sum by (instance) (rate(node_disk_written_bytes_total{cluster=~"$cluster"}[5m]))',
    ],
  },
  {
    key: 'tcp',
    title: 'TCP 已建连接',
    unit: '',
    scale: 1,
    name_labels: ['instance'],
    exprs: ['sum by (instance) (node_netstat_Tcp_CurrEstab{cluster=~"$cluster"})'],
  },
  {
    key: 'conntrack',
    title: 'conntrack 利用率',
    unit: '%',
    scale: 1,
    name_labels: ['instance'],
    threshold: 90,
    exprs: [
      'max by (instance) (node_nf_conntrack_entries{cluster=~"$cluster"} / node_nf_conntrack_entries_limit{cluster=~"$cluster"}) * 100',
    ],
  },
  {
    key: 'proc_cpu',
    title: 'Top 20 进程 · CPU',
    unit: '%',
    scale: 100,
    name_labels: ['groupname'],
    exprs: ['topk(20, sum by (groupname) (rate(namedprocess_namegroup_cpu_seconds_total{cluster=~"$cluster"}[5m])))'],
  },
  {
    key: 'proc_mem',
    title: 'Top 20 进程 · 内存',
    unit: 'MiB',
    scale: 1 / 1_048_576,
    name_labels: ['groupname'],
    exprs: [
      'topk(20, sum by (groupname) (namedprocess_namegroup_memory_bytes{cluster=~"$cluster",memtype="resident"}))',
    ],
  },
];

module.exports = { HOST_PANELS };
