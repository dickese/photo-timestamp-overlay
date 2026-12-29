import AddressCompositions from "@/components/AddressCompositions";
import CompositionBrowsePage from "@/components/CompositionBrowsePage";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <CompositionBrowsePage title="Compositions theo địa chỉ">
      <AddressCompositions key={id} addressId={id} />
    </CompositionBrowsePage>
  );
}
